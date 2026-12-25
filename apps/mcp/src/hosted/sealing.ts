/**
 * A delegation's refresh token, sealed at rest (KF-ADR-0047 decision 3).
 *
 *   kfmd1.<nonce, 12 bytes base64url>.<AES-256-GCM ciphertext and tag, base64url>
 *
 * The key is 32 random bytes in a file only kf-mcp's unit reads (`KF_MCP_CONNECTION_KEY_FILE`,
 * base64), generated on the host by provision-host.sh and never in a backup or an export. The
 * additional data binds each envelope to the row it was written for (its delegation id and the
 * person's subject), so an envelope copied into another person's row does not open. The database
 * refuses anything that is not an envelope in this shape (`org.agent_delegation`'s check), so a
 * refresh token cannot be stored in the clear by a mistake here.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const ENVELOPE = /^kfmd1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/;
const AAD_TAG = 'kf-mcp-delegation-v1';

export class SealRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealRefused';
  }
}

export interface Sealer {
  seal(plaintext: string, binding: SealBinding): string;
  open(envelope: string, binding: SealBinding): string;
}

/** What an envelope is bound to: it opens only for the same row. */
export interface SealBinding {
  readonly delegationId: string;
  readonly subject: string;
}

function aad(binding: SealBinding): Buffer {
  return Buffer.from(`${AAD_TAG}\0${binding.delegationId}\0${binding.subject}`, 'utf8');
}

export function sealerFromKey(key: Uint8Array): Sealer {
  if (key.length !== 32) throw new SealRefused('the connection key must be 32 bytes');
  const k = Buffer.from(key);
  return {
    seal(plaintext, binding) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', k, nonce);
      cipher.setAAD(aad(binding));
      const body = Buffer.concat([
        cipher.update(plaintext, 'utf8'),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return `kfmd1.${nonce.toString('base64url')}.${body.toString('base64url')}`;
    },
    open(envelope, binding) {
      const match = ENVELOPE.exec(envelope);
      if (match === null) throw new SealRefused('not a sealed delegation');
      const nonce = Buffer.from(match[1]!, 'base64url');
      const body = Buffer.from(match[2]!, 'base64url');
      if (nonce.length !== 12 || body.length < 17) throw new SealRefused('not a sealed delegation');
      const decipher = createDecipheriv('aes-256-gcm', k, nonce);
      decipher.setAAD(aad(binding));
      decipher.setAuthTag(body.subarray(body.length - 16));
      try {
        return Buffer.concat([
          decipher.update(body.subarray(0, body.length - 16)),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        // Another key, another row, or bytes that were changed: never which.
        throw new SealRefused('the sealed delegation does not open under this key for this row');
      }
    },
  };
}

/**
 * The key from its file: owner-only, one line of base64 decoding to 32 bytes. Read once at start;
 * a key anyone else on the host can read is refused, as every secret file here is.
 */
export function readConnectionKey(path: string): Uint8Array {
  let info;
  try {
    info = statSync(path);
  } catch {
    throw new SealRefused(`the connection key file ${path} cannot be read`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new SealRefused(
      `the connection key file ${path} is readable by others (mode ${(info.mode & 0o777).toString(8)})`,
    );
  }
  const raw = readFileSync(path, 'utf8').trim();
  const key = Buffer.from(raw, 'base64');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw) || key.length !== 32) {
    throw new SealRefused(`the connection key file ${path} does not hold 32 bytes of base64`);
  }
  return key;
}
