/**
 * The authorization mask a retrieval engine scores under (§64A, KF-SAS-RQ-213 to RQ-215, RQ-223).
 *
 * The retrieval index holds a vector and an object identifier. It holds no record text and no
 * authorization input, so it cannot decide who may read what — and that is the point: a copy of
 * an authorization decision goes stale, and a stale copy of THAT decision is a disclosure rather
 * than a wrong answer. The decision is therefore taken here, against live records, once per query,
 * and crosses to the engine as a mask over its slot ordering.
 *
 * Two things make that affordable. A caller's read authority reduces to a ceiling over four bands
 * plus a small explicit allow map (`AccessCoverage`), resolved in one query per request. And band
 * membership is a property of the organization rather than of the caller, so the same four bitmaps
 * serve everyone and can be cached against a version that moves whenever a classification does.
 *
 * The cache is memory-only, and that is a requirement rather than a convenience (KF-SAS-RQ-223).
 * Written to disk it becomes a durable copy of an authorization input, which is the category this
 * whole design exists to eliminate.
 */

import { randomUUID } from 'node:crypto';

import { reaches, type ReadCoverage } from '@kf/authorization';
import type { Tx } from '@kf/database';

/** The four bands, lowest first. The order is the rank order and is relied upon. */
export const BANDS = ['public', 'internal', 'confidential', 'restricted'] as const;
export type Band = (typeof BANDS)[number];

/**
 * The engine's slot ordering, as the engine reports it.
 *
 * `objectIds[i]` is the record at slot `i`. Slots are append-only and positional, which is what
 * makes a short mask safe to pad closed and a long one unsafe to truncate (KF-SAS-RQ-215).
 */
export interface SlotMap {
  /** The engine's own generation for this index. A bitmap is only valid against the one it was built from. */
  readonly generation: string;
  readonly objectIds: readonly string[];
}

/** Band membership over one slot ordering, valid for exactly one (bandVersion, generation) pair. */
export interface BandBitmaps {
  readonly organizationId: string;
  /** The version token (`currentBandVersion`): opaque, compared whole, never ordered. */
  readonly bandVersion: string;
  readonly generation: string;
  readonly slotCount: number;
  /** `bands[band][slot]` is 1 when that slot's record sits in that band. */
  readonly bands: Readonly<Record<Band, Uint8Array>>;
  /**
   * Slots whose identifier resolved to no record in this organization.
   *
   * Never readable. An index that names a record the database does not have has either outrun it
   * or been pointed at a different one, and neither is a reason to show anybody anything.
   */
  readonly unresolved: Uint8Array;
}

export class BandVersionMoved extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(
      `band version moved from ${expected} to ${actual}; the bitmaps were built against records ` +
        'that have since been reclassified and must be rebuilt rather than reused',
    );
    this.name = 'BandVersionMoved';
  }
}

export class GenerationMismatch extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(
      `retrieval index generation is ${actual}, bitmaps were built for ${expected}; the slot ` +
        'ordering has moved and a mask built against the old one would scope the scan by a ' +
        'foreign ordering',
    );
    this.name = 'GenerationMismatch';
  }
}

/**
 * The version as stored: the row's epoch and its counter, or no row at all.
 *
 * The epoch is a fresh uuidv7 each time the row is created (20260925064100). The counter alone
 * restarts at 1 when a lost row is recreated, so it can climb back to a value a cache already
 * holds; the pair cannot repeat, because a recreated row never has an epoch seen before.
 */
interface StoredBandVersion {
  readonly epoch: string | null;
  readonly counter: bigint;
}

async function readBandVersion(tx: Tx, organizationId: string): Promise<StoredBandVersion> {
  const rows = await tx.query<{ epoch: string; version: string }>(
    'select /* retrieval.band-version */ epoch::text as epoch, version::text as version from retrieval.band_version where organization_id = $1',
    [organizationId],
  );
  const row = rows[0];
  return row === undefined
    ? { epoch: null, counter: 0n }
    : { epoch: row.epoch, counter: BigInt(row.version) };
}

function sameStoredVersion(a: StoredBandVersion, b: StoredBandVersion): boolean {
  return a.epoch === b.epoch && a.counter === b.counter;
}

/**
 * The token for a stored version: `<epoch>.<counter>`.
 *
 * With no row — nothing written yet, or the derived row lost to a restore that excluded it — the
 * token is `unversioned.<random>`, different on every call. There is no version to key a cache
 * on, so nothing built in that window may ever be matched again: the random part guarantees it.
 */
function tokenFor(stored: StoredBandVersion): string {
  return stored.epoch === null
    ? `unversioned.${randomUUID()}`
    : `${stored.epoch}.${stored.counter.toString()}`;
}

/**
 * The organization's current band version token. Cheap: one row, primary-key lookup.
 *
 * Opaque. Compare it whole with `===` and never order it: the counter restarts under a new epoch,
 * so "greater" means nothing across a lost row. While no row exists every call returns a
 * different token, which makes every cached bitmap and every pushed one stale — the safe
 * direction for a window that ends with the next band-moving write.
 */
export async function currentBandVersion(tx: Tx, organizationId: string): Promise<string> {
  return tokenFor(await readBandVersion(tx, organizationId));
}

/**
 * Derive band membership for one slot ordering.
 *
 * Reads the version FIRST and again at the end, and refuses if it moved. A reclassification
 * landing mid-derivation would otherwise produce a bitmap that is neither the before state nor
 * the after — internally inconsistent in a way no version stamp would reveal, because the stamp
 * would name a state the bitmap never held.
 */
export async function buildBandBitmaps(
  tx: Tx,
  organizationId: string,
  slots: SlotMap,
): Promise<BandBitmaps> {
  const before = await readBandVersion(tx, organizationId);

  const bands = Object.fromEntries(
    BANDS.map((band) => [band, new Uint8Array(slots.objectIds.length)]),
  ) as Record<Band, Uint8Array>;
  const unresolved = new Uint8Array(slots.objectIds.length);

  if (slots.objectIds.length > 0) {
    const rows = await tx.query<{ slot: number; classification: string | null }>(
      'select /* retrieval.slot-bands */ slot, classification from retrieval.slot_bands($1, $2::uuid[])',
      [organizationId, [...slots.objectIds]],
    );
    for (const row of rows) {
      const index = Number(row.slot) - 1; // `with ordinality` counts from one.
      const band = row.classification as Band | null;
      if (band === null || !(band in bands)) {
        // An unknown classification is treated exactly as an unresolved one. A band this build
        // does not know about is not a band it may guess the rank of.
        unresolved[index] = 1;
        continue;
      }
      bands[band][index] = 1;
    }
  }

  const after = await readBandVersion(tx, organizationId);
  if (!sameStoredVersion(before, after)) {
    throw new BandVersionMoved(tokenFor(before), tokenFor(after));
  }

  return {
    organizationId,
    bandVersion: tokenFor(before),
    generation: slots.generation,
    slotCount: slots.objectIds.length,
    bands,
    unresolved,
  };
}

/**
 * The mask for one caller, over one index.
 *
 * A slot is scorable when the caller's ceiling reaches its band AND a live grant reaches the
 * record AND the record is not subtracted from the caller (an exclusion, a hold). The ceiling
 * alone is not sufficient: access is a grant on every read (ADR 0016, ADR 0027), and a person
 * cleared to a level still reads only what the one rule admits (`reaches`).
 *
 * The returned mask is exactly `slotCount` long. It is never longer — a mask longer than the
 * index is refused by the engine, correctly, because it cannot be a stale bitmap and can only be
 * one built against a different index.
 */
export function maskFor(
  bitmaps: BandBitmaps,
  coverage: ReadCoverage,
  ceiling: Band,
  slots: SlotMap,
): Uint8Array {
  if (slots.generation !== bitmaps.generation) {
    throw new GenerationMismatch(bitmaps.generation, slots.generation);
  }
  if (slots.objectIds.length !== bitmaps.slotCount) {
    throw new GenerationMismatch(bitmaps.generation, slots.generation);
  }

  const reachable = BANDS.slice(0, BANDS.indexOf(ceiling) + 1);
  const mask = new Uint8Array(bitmaps.slotCount);

  for (let slot = 0; slot < bitmaps.slotCount; slot += 1) {
    if (bitmaps.unresolved[slot] === 1) continue;
    const band = reachable.find((candidate) => bitmaps.bands[candidate][slot] === 1);
    if (band === undefined) continue; // Above the ceiling, or in no band this build knows.
    const objectId = slots.objectIds[slot];
    if (objectId === undefined) continue;
    if (reaches(coverage, { id: objectId, classification: band })) mask[slot] = 1;
  }

  return mask;
}

/**
 * The process-local bitmap cache (KF-SAS-RQ-223: memory only, never written anywhere).
 *
 * One entry per organization and index generation, reused only while the current version token
 * equals the one it was built under — the whole token, epoch and counter, so a counter that
 * restarted under a new epoch after a lost row can never revalidate an old entry. While no row
 * exists the token is fresh on every read and nothing is reused.
 */
export class BandBitmapCache {
  readonly #entries = new Map<string, BandBitmaps>();

  async get(tx: Tx, organizationId: string, slots: SlotMap): Promise<BandBitmaps> {
    const key = `${organizationId}\u0000${slots.generation}`;
    const cached = this.#entries.get(key);
    if (cached !== undefined && cached.slotCount === slots.objectIds.length) {
      const current = await currentBandVersion(tx, organizationId);
      if (current === cached.bandVersion) return cached;
    }
    const built = await buildBandBitmaps(tx, organizationId, slots);
    this.#entries.set(key, built);
    return built;
  }

  /** Entries held, for tests and for the operator's memory accounting. */
  get size(): number {
    return this.#entries.size;
  }
}

/** How many slots a mask admits. For the withholding ledger, and for telling an empty mask from a full one. */
export function admitted(mask: Uint8Array): number {
  let total = 0;
  for (const bit of mask) total += bit;
  return total;
}

export * from './protocol.js';
export * from './client.js';
export * from './engine.js';
