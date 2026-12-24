import { get, type Caller } from './client';
import { record } from './validation';

/** One training run the reader may read, as `GET /ml/runs` lists it. */
export interface MlRunSummary {
  readonly authorityId: string;
  readonly revisionId: string;
  readonly recordedAt: string;
}

export interface MlRunList {
  readonly runs: readonly MlRunSummary[];
  readonly more: boolean;
}

export function parseMlRunList(value: unknown): MlRunList {
  const body = record(value);
  const runs = body?.['runs'];
  if (
    body === undefined ||
    body['format'] !== 'kf-ml-run-list-v1' ||
    typeof body['more'] !== 'boolean' ||
    !Array.isArray(runs) ||
    !runs.every((candidate) => {
      const run = record(candidate);
      return (
        run !== undefined &&
        typeof run['authorityId'] === 'string' &&
        typeof run['revisionId'] === 'string' &&
        typeof run['recordedAt'] === 'string'
      );
    })
  ) {
    throw new Error('ML run list did not match contract');
  }
  return { runs: runs as MlRunSummary[], more: body['more'] };
}

/** The training runs whose lineage the caller may read, newest first. */
export async function getMlRuns(caller: Caller): Promise<MlRunList> {
  return get('/ml/runs', caller, parseMlRunList);
}
