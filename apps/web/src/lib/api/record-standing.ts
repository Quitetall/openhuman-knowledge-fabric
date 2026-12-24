import { get, type Caller } from './client';
import { parseHistoryEvents, type ObjectView } from './object-views';
import { record } from './validation';
import { parseVerification, type Verification } from './verification';

/**
 * Why a person may not verify a record, as `GET /objects/:id/verification` states it. Each has its
 * own plain sentence on the record page (components/record-verify.tsx).
 */
export type VerifyWhyNot = 'verified' | 'agent' | 'own_record' | 'not_authority';

const WHY_NOT: ReadonlySet<string> = new Set(['verified', 'agent', 'own_record', 'not_authority']);

/**
 * One record's verification and whether this person may verify it now — the API's answer, from
 * the same checks `verify_record` makes. Parsed fail CLOSED: an answer this page cannot read
 * offers no button and states the verification as unverified.
 */
export interface RecordStanding {
  readonly verification: Verification;
  /** When verified: the verifier's name as this reader may read it, and when. */
  readonly verifiedByName?: string;
  readonly verifiedAt?: string;
  /** The version the record was read at, which a verify names. */
  readonly rowVersion: number;
  readonly verify:
    | { readonly allowed: true }
    | { readonly allowed: false; readonly why: VerifyWhyNot | 'unknown' };
}

export function parseRecordStanding(value: unknown): RecordStanding {
  const body = record(value);
  const verification = parseVerification(body?.['verification']);
  const rowVersion = body?.['rowVersion'];
  const verify = record(body?.['verify']);
  const why = verify?.['why'];
  const name = body?.['verifiedByName'];
  const at = record(body?.['verification'])?.['verifiedAt'];
  const standing = {
    verification,
    ...(verification.verified && typeof name === 'string' && name.trim() !== ''
      ? { verifiedByName: name.trim() }
      : {}),
    ...(verification.verified && typeof at === 'string' ? { verifiedAt: at } : {}),
  };
  if (typeof rowVersion !== 'number' || !Number.isSafeInteger(rowVersion)) {
    return { ...standing, rowVersion: 0, verify: { allowed: false, why: 'unknown' } };
  }
  if (verify?.['allowed'] === true && !verification.verified) {
    return { ...standing, rowVersion, verify: { allowed: true } };
  }
  return {
    ...standing,
    rowVersion,
    verify: {
      allowed: false,
      why: typeof why === 'string' && WHY_NOT.has(why) ? (why as VerifyWhyNot) : 'unknown',
    },
  };
}

export function getRecordStanding(id: string, caller: Caller): Promise<RecordStanding> {
  return get(`/objects/${encodeURIComponent(id)}/verification`, caller, parseRecordStanding);
}

/** A record's history, each act naming who did it as this reader may read them. */
export function getRecordHistory(id: string, caller: Caller): Promise<ObjectView['history']> {
  return get(`/objects/${encodeURIComponent(id)}/history`, caller, (value) =>
    parseHistoryEvents(record(value)?.['events']),
  );
}
