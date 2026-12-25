import {
  apiBaseUrl,
  callerHeaders,
  decodeSuccessfulResponse,
  parseResponse,
  type Caller,
} from './client';
import { record } from './validation';
import { parseVerification, type Verification } from './verification';

/**
 * The Object View as the API serves it: a projection Result (members and relationships from
 * one engine) plus facets that are not corpus members. Parsed, never trusted.
 */
export interface ObjectViewMember {
  readonly objectId: string;
  readonly objectType: string;
  readonly classification: string;
  readonly contentDigest: string;
  readonly itemState: string;
  readonly lifecycleState?: string;
  readonly title?: string;
  readonly content?: Record<string, unknown>;
  /** Always present: a member the API sent without one is shown as unverified. */
  readonly verification: Verification;
}

export interface ObjectView {
  readonly projectionDigest: string;
  readonly corpusDigest: string;
  readonly subject: ObjectViewMember;
  readonly relationships: readonly ObjectViewMember[];
  readonly edges: readonly {
    readonly sourceId: string;
    readonly targetId: string;
    readonly relationType: string;
  }[];
  readonly history: readonly {
    readonly seq: string;
    readonly action_type: string;
    readonly actor_id: string;
    /** The actor's name as the reader may read it; null when their record is not visible. */
    readonly actor_name: string | null;
    readonly recorded_at: string;
    readonly reason: string | null;
  }[];
  readonly availableActions: readonly {
    readonly actionType: string;
    readonly toStates: readonly string[];
  }[];
}

function member(value: unknown): ObjectViewMember | undefined {
  const m = record(value);
  if (m === undefined) return undefined;
  const { objectId, objectType, classification, contentDigest, itemState } = m;
  if (
    typeof objectId !== 'string' ||
    typeof objectType !== 'string' ||
    typeof classification !== 'string' ||
    typeof contentDigest !== 'string' ||
    typeof itemState !== 'string'
  ) {
    return undefined;
  }
  return {
    objectId,
    objectType,
    classification,
    contentDigest,
    itemState,
    verification: parseVerification(m['verification']),
    ...(typeof m['lifecycleState'] === 'string' ? { lifecycleState: m['lifecycleState'] } : {}),
    ...(typeof m['title'] === 'string' ? { title: m['title'] } : {}),
    ...(record(m['content']) === undefined ? {} : { content: record(m['content'])! }),
  };
}

/**
 * History events as the Object View's facet and `GET /objects/:id/history` both carry them: each
 * act, who did it (by name when the reader may read them, else null), when, and why.
 */
export function parseHistoryEvents(value: unknown): ObjectView['history'] {
  return (Array.isArray(value) ? value : [])
    .map(record)
    .filter((e): e is Record<string, unknown> => e !== undefined)
    .map((e) => ({
      seq: String(e['seq']),
      action_type: String(e['action_type']),
      actor_id: String(e['actor_id']),
      actor_name:
        typeof e['actor_name'] === 'string' && e['actor_name'].trim() !== ''
          ? e['actor_name'].trim()
          : null,
      recorded_at: String(e['recorded_at']),
      reason: typeof e['reason'] === 'string' ? e['reason'] : null,
    }));
}

export function parseObjectView(value: unknown): ObjectView {
  const body = record(value);
  const result = record(body?.['result']);
  const facets = record(body?.['facets']);
  const sections = result?.['sections'];
  if (result === undefined || !Array.isArray(sections)) {
    throw new Error('object view response is not a projection result');
  }
  const bySection = new Map<string, unknown[]>();
  for (const section of sections) {
    const s = record(section);
    if (s !== undefined && typeof s['id'] === 'string' && Array.isArray(s['members'])) {
      bySection.set(s['id'], s['members']);
    }
  }
  const subject = member(bySection.get('subject')?.[0]);
  if (subject === undefined) throw new Error('object view has no subject');
  const relationships = (bySection.get('relationships') ?? [])
    .map(member)
    .filter((m): m is ObjectViewMember => m !== undefined);
  const edges = (Array.isArray(result['edges']) ? result['edges'] : [])
    .map(record)
    .filter((e): e is Record<string, unknown> => e !== undefined)
    .filter(
      (e) =>
        typeof e['sourceId'] === 'string' &&
        typeof e['targetId'] === 'string' &&
        typeof e['relationType'] === 'string',
    )
    .map((e) => ({
      sourceId: String(e['sourceId']),
      targetId: String(e['targetId']),
      relationType: String(e['relationType']),
    }));
  const source = record(result['source']);
  const events = parseHistoryEvents(record(facets?.['history'])?.['events']);
  const actions = (Array.isArray(facets?.['availableActions']) ? facets['availableActions'] : [])
    .map(record)
    .filter((a): a is Record<string, unknown> => a !== undefined)
    .map((a) => ({
      actionType: String(a['actionType']),
      toStates: Array.isArray(a['toStates']) ? a['toStates'].map(String) : [],
    }));
  return {
    projectionDigest: String(result['projectionDigest'] ?? ''),
    corpusDigest: String(source?.['corpusDigest'] ?? ''),
    subject,
    relationships,
    edges,
    history: events,
    availableActions: actions,
  };
}

/**
 * Bring the caller's master record up to date and read the Object View — a recorded act.
 *
 * Only ever called from a form the person submitted (a server action). `GET /objects/:id`
 * reports a stale record as `master_record_stale` instead of compiling it, because a GET is
 * what a cross-site link produces.
 */
export async function refreshObjectView(id: string, caller: Caller): Promise<ObjectView> {
  const response = await fetch(`${apiBaseUrl()}/objects/${encodeURIComponent(id)}/refresh`, {
    method: 'POST',
    headers: callerHeaders(caller),
    body: '{}',
    cache: 'no-store',
  });
  return decodeSuccessfulResponse(await parseResponse(response), parseObjectView);
}
