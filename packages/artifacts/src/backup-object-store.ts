/**
 * An S3 bucket as an off-site backup destination (ADR 0039).
 *
 * Kept apart from `ObjectStore` on purpose: this holds ENCRYPTED BACKUPS, not artifact versions,
 * so it is never in the store registry and never bound to `content.artifact_store`. It does four
 * things and refuses, by name, every way each can go wrong:
 *
 *   - `put` ships one file and returns the version the bucket gave it, having READ THAT VERSION
 *     BACK in full and measured it. A copy verified only where it was written proves the writer
 *     worked (SAS §87); the read-back is the destination's own answer.
 *   - It sets object-lock retention when one is configured, and a bucket that cannot hold one
 *     is refused before a byte is sent rather than accepted with a quieter guarantee.
 *   - `pull` fetches EXACTLY the recorded version into a new owner-only file, and refuses a
 *     response for any other version.
 *   - It never names a credential: the SDK is given the key, errors are reduced to their S3 code
 *     and status before they leave here.
 *
 * Bodies are streamed, never held in memory: a backup can be larger than this process may use.
 * One PUT carries at most 5 GiB (the S3 single-request limit, B2's included); a larger archive
 * is refused by name rather than half-sent.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat, unlink } from 'node:fs/promises';
import {
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  GetObjectRetentionCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { S3Config } from './internal/store-contracts.js';

/** The S3 single-PUT ceiling. */
export const MAX_SINGLE_PUT_BYTES = 5 * 1024 * 1024 * 1024;

export type BackupCopyRefusal =
  | 'bucket_not_versioned'
  | 'object_lock_unavailable'
  | 'object_too_large'
  | 'no_version_returned'
  | 'destination_size_mismatch'
  | 'destination_digest_mismatch'
  | 'retention_not_applied'
  | 'version_not_found'
  | 'version_mismatch'
  | 'store_error';

/** A refusal with a stable name. The message never carries a credential. */
export class BackupCopyRefused extends Error {
  readonly code: BackupCopyRefusal;

  constructor(code: BackupCopyRefusal, message: string) {
    super(`${code}: ${message}`);
    this.name = 'BackupCopyRefused';
    this.code = code;
  }
}

export type RetentionMode = 'GOVERNANCE' | 'COMPLIANCE';

export interface Retention {
  readonly mode: RetentionMode;
  readonly days: number;
}

export interface CopiedObject {
  readonly bucket: string;
  readonly key: string;
  readonly versionId: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  /** The retention the bucket REPORTS on this version after the copy; null when none. */
  readonly retention: { readonly mode: RetentionMode; readonly retainUntil: string } | null;
}

export interface PulledObject {
  readonly versionId: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

interface Measured {
  readonly sha256: string;
  readonly md5Base64: string;
  readonly sizeBytes: number;
}

async function measureFile(path: string): Promise<Measured> {
  const sha256 = createHash('sha256');
  const md5 = createHash('md5');
  let sizeBytes = 0;
  for await (const chunk of createReadStream(path)) {
    const bytes = chunk as Buffer;
    sha256.update(bytes);
    md5.update(bytes);
    sizeBytes += bytes.length;
  }
  return { sha256: sha256.digest('hex'), md5Base64: md5.digest('base64'), sizeBytes };
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

function nameOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) return String(error);
  const shaped = error as { name?: unknown; Code?: unknown };
  return String(shaped.Code ?? shaped.name ?? 'Error');
}

/** An SDK error reduced to its S3 code and status: nothing it quoted travels further. */
function storeError(what: string, error: unknown): BackupCopyRefused {
  const status = statusOf(error);
  return new BackupCopyRefused(
    'store_error',
    `${what} failed: ${nameOf(error)}${status === undefined ? '' : ` (HTTP ${String(status)})`}`,
  );
}

export class S3BackupObjectStore {
  readonly #client: S3Client;
  readonly #bucket: string;

  constructor(config: S3Config) {
    this.#client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      forcePathStyle: config.forcePathStyle ?? true,
      // Integrity is carried by Content-MD5 (which every S3-compatible store and object lock
      // accept) and proven by the full read-back, not by the SDK's optional trailing checksums,
      // which some S3-compatible stores have refused.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    this.#bucket = config.bucket;
  }

  get bucket(): string {
    return this.#bucket;
  }

  /** Whether the bucket keeps versions. A copy without a version id cannot be pinned. */
  async #requireVersioning(): Promise<void> {
    let status: string | undefined;
    try {
      status = (await this.#client.send(new GetBucketVersioningCommand({ Bucket: this.#bucket })))
        .Status;
    } catch (error: unknown) {
      throw storeError(`reading versioning on bucket ${this.#bucket}`, error);
    }
    if (status !== 'Enabled') {
      throw new BackupCopyRefused(
        'bucket_not_versioned',
        `bucket ${this.#bucket} reports versioning ${status ?? 'never enabled'}; an off-site copy ` +
          'must be a version the drill can pull back by id',
      );
    }
  }

  /** Whether the bucket can hold object-lock retention at all. */
  async objectLockEnabled(): Promise<boolean> {
    try {
      const r = await this.#client.send(
        new GetObjectLockConfigurationCommand({ Bucket: this.#bucket }),
      );
      return r.ObjectLockConfiguration?.ObjectLockEnabled === 'Enabled';
    } catch (error: unknown) {
      const name = nameOf(error);
      if (
        name === 'ObjectLockConfigurationNotFoundError' ||
        name === 'ObjectLockConfigurationNotFound' ||
        statusOf(error) === 404
      ) {
        return false;
      }
      throw storeError(`reading object lock on bucket ${this.#bucket}`, error);
    }
  }

  async #retentionOf(
    key: string,
    versionId: string,
  ): Promise<{ mode: RetentionMode; retainUntil: string } | null> {
    try {
      const r = await this.#client.send(
        new GetObjectRetentionCommand({ Bucket: this.#bucket, Key: key, VersionId: versionId }),
      );
      const mode = r.Retention?.Mode;
      const until = r.Retention?.RetainUntilDate;
      if ((mode !== 'GOVERNANCE' && mode !== 'COMPLIANCE') || until === undefined) return null;
      return { mode, retainUntil: new Date(until).toISOString() };
    } catch (error: unknown) {
      const name = nameOf(error);
      if (
        name === 'NoSuchObjectLockConfiguration' ||
        name === 'ObjectLockConfigurationNotFoundError' ||
        statusOf(error) === 404
      ) {
        return null;
      }
      throw storeError(`reading retention of ${key}`, error);
    }
  }

  /**
   * Ship `path` to `key`, read the returned version back in full, and say what was measured.
   * Every check happens before this returns; a caller that records the result records a copy
   * the destination itself has vouched for.
   */
  async put(path: string, key: string, retention?: Retention): Promise<CopiedObject> {
    const { size } = await stat(path);
    if (size > MAX_SINGLE_PUT_BYTES) {
      throw new BackupCopyRefused(
        'object_too_large',
        `${String(size)} bytes exceeds the ${String(MAX_SINGLE_PUT_BYTES)}-byte single-PUT limit`,
      );
    }
    await this.#requireVersioning();
    const lock = await this.objectLockEnabled();
    if (retention !== undefined && !lock) {
      throw new BackupCopyRefused(
        'object_lock_unavailable',
        `retention ${retention.mode} ${String(retention.days)}d is configured and bucket ` +
          `${this.#bucket} has no object lock; nothing was sent. Create the bucket with object ` +
          'lock enabled, or remove the retention setting deliberately',
      );
    }

    const source = await measureFile(path);
    if (source.sizeBytes !== size) {
      throw new BackupCopyRefused('destination_size_mismatch', `${path} changed while being read`);
    }
    const retainUntil =
      retention === undefined ? undefined : new Date(Date.now() + retention.days * 86_400_000);

    let versionId: string | undefined;
    try {
      const r = await this.#client.send(
        new PutObjectCommand({
          Bucket: this.#bucket,
          Key: key,
          Body: createReadStream(path),
          ContentLength: source.sizeBytes,
          ContentMD5: source.md5Base64,
          ContentType: 'application/pgp-encrypted',
          ...(retention === undefined
            ? {}
            : { ObjectLockMode: retention.mode, ObjectLockRetainUntilDate: retainUntil }),
        }),
      );
      versionId = r.VersionId;
    } catch (error: unknown) {
      throw storeError(`uploading ${key}`, error);
    }
    if (versionId === undefined || versionId === '' || versionId === 'null') {
      throw new BackupCopyRefused(
        'no_version_returned',
        `bucket ${this.#bucket} accepted ${key} without a version id`,
      );
    }

    // Re-measured THERE: the version the bucket just named, read back from the bucket.
    const read = await this.#readVersion(key, versionId, async (chunks) => {
      const hash = createHash('sha256');
      let sizeBytes = 0;
      for await (const chunk of chunks) {
        hash.update(chunk);
        sizeBytes += chunk.length;
      }
      return { sha256: hash.digest('hex'), sizeBytes };
    });
    if (read.sizeBytes !== source.sizeBytes) {
      throw new BackupCopyRefused(
        'destination_size_mismatch',
        `version ${versionId} of ${key} reads back ${String(read.sizeBytes)} bytes; ` +
          `${String(source.sizeBytes)} were sent`,
      );
    }
    if (read.sha256 !== source.sha256) {
      throw new BackupCopyRefused(
        'destination_digest_mismatch',
        `version ${versionId} of ${key} reads back as ${read.sha256}; ${source.sha256} was sent`,
      );
    }

    const observed = lock ? await this.#retentionOf(key, versionId) : null;
    if (retention !== undefined && retainUntil !== undefined) {
      // The bucket's own report, with one second for its timestamp precision.
      if (
        observed === null ||
        observed.mode !== retention.mode ||
        new Date(observed.retainUntil).getTime() < retainUntil.getTime() - 1000
      ) {
        throw new BackupCopyRefused(
          'retention_not_applied',
          `version ${versionId} of ${key} reports retention ` +
            `${observed === null ? 'none' : `${observed.mode} until ${observed.retainUntil}`}; ` +
            `${retention.mode} until ${retainUntil.toISOString()} was requested`,
        );
      }
    }
    return {
      bucket: this.#bucket,
      key,
      versionId,
      sha256: read.sha256,
      sizeBytes: read.sizeBytes,
      retention: observed,
    };
  }

  /**
   * Fetch exactly `versionId` of `key` into `destination`, which must not exist and is created
   * owner-only. Measured on the way through; the caller compares with what it recorded.
   */
  async pull(key: string, versionId: string, destination: string): Promise<PulledObject> {
    const file = await open(destination, 'wx', 0o600);
    let complete = false;
    try {
      const measured = await this.#readVersion(key, versionId, async (chunks) => {
        const hash = createHash('sha256');
        let sizeBytes = 0;
        for await (const chunk of chunks) {
          hash.update(chunk);
          sizeBytes += chunk.length;
          await file.write(chunk);
        }
        await file.sync();
        return { sha256: hash.digest('hex'), sizeBytes };
      });
      complete = true;
      return { versionId, ...measured };
    } finally {
      await file.close();
      // Half a pulled archive must not be left looking like one.
      if (!complete) await unlink(destination).catch(() => undefined);
    }
  }

  async #readVersion<T>(
    key: string,
    versionId: string,
    consume: (chunks: AsyncIterable<Buffer>) => Promise<T>,
  ): Promise<T> {
    let response;
    try {
      response = await this.#client.send(
        new GetObjectCommand({ Bucket: this.#bucket, Key: key, VersionId: versionId }),
      );
    } catch (error: unknown) {
      const name = nameOf(error);
      const status = statusOf(error);
      if (
        name === 'NoSuchVersion' ||
        name === 'NoSuchKey' ||
        status === 404 ||
        (name === 'InvalidArgument' && status === 400)
      ) {
        throw new BackupCopyRefused(
          'version_not_found',
          `bucket ${this.#bucket} has no version ${versionId} of ${key} (${name})`,
        );
      }
      throw storeError(`reading version ${versionId} of ${key}`, error);
    }
    if (response.VersionId !== versionId) {
      throw new BackupCopyRefused(
        'version_mismatch',
        `asked for version ${versionId} of ${key} and the bucket answered with ` +
          `${response.VersionId ?? 'no version'}`,
      );
    }
    if (response.Body === undefined) {
      throw new BackupCopyRefused(
        'version_not_found',
        `version ${versionId} of ${key} has no body`,
      );
    }
    const body = response.Body as AsyncIterable<unknown>;
    async function* bytes(): AsyncIterable<Buffer> {
      for await (const chunk of body) {
        if (Buffer.isBuffer(chunk)) yield chunk;
        else if (chunk instanceof Uint8Array) {
          yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        } else if (typeof chunk === 'string') yield Buffer.from(chunk);
        else throw new TypeError('object store returned a non-byte body chunk');
      }
    }
    return consume(bytes());
  }
}
