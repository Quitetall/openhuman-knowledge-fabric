/**
 * The author's read grant (REQ-280), over a fake transaction: which created records get one, and
 * what it says. The database test (`tests/database/author-reads.test.ts`) proves the grant is read
 * by every surface; this pins the decision itself, in milliseconds.
 */

import { describe, expect, it } from 'vitest';
import type { ActionRequest, ObjectRow } from '@kf/actions';
import type { Tx } from '@kf/database';
import { AUTHOR_READ_REASON, grantAuthorRead } from './author-read.js';

const ORG = '33333333-3333-7333-8333-333333333333';
const AUTHOR = '11111111-1111-7111-8111-111111111111';
const SOMEONE = '66666666-6666-7666-8666-666666666666';
const ACTION = '77777777-7777-7777-8777-777777777777';
const NOTE = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
const NOTICE = 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
const THEIRS = 'cccccccc-cccc-7ccc-8ccc-cccccccccccc';

const REQUEST: ActionRequest = {
  actionType: 'record_observation',
  actorId: AUTHOR,
  actingRoleId: '22222222-2222-7222-8222-222222222222',
  targetIds: [],
  idempotencyKey: 'author-read-0001',
  organizationId: ORG,
  maxClassification: 'internal',
};

function created(id: string, createdBy = AUTHOR, objectType = 'observation'): ObjectRow {
  return {
    id,
    object_type: objectType,
    lifecycle_state: 'captured',
    row_version: '1',
    organization_id: ORG,
    created_by: createdBy,
  };
}

/** Records classified as given; the author's reach is organization-wide up to `ceiling`. */
function fakeTx(classifications: Record<string, string>, ceiling: string | null) {
  const inserted: unknown[][] = [];
  const tx = {
    async query(sql: string) {
      if (sql.includes('read-grant.classifications')) {
        return Object.entries(classifications).map(([id, classification]) => ({
          id,
          classification,
        }));
      }
      if (sql.includes('access-grants.coverage')) {
        return [
          {
            source: 'role_assignment',
            source_id: '44444444-4444-7444-8444-444444444444',
            scope_object_id: ORG,
            covers: ORG,
            classification_ceiling: ceiling,
            reason: 'role performer',
            role_path: null,
          },
        ];
      }
      // The one read rule's subtractions (§18): nothing excludes this author or holds a record.
      if (sql.includes('read-grant.subtractions')) return [];
      throw new Error(`unexpected query(): ${sql}`);
    },
    async one(sql: string, params: unknown[]) {
      if (sql.includes('insert into org.access_grant')) {
        inserted.push(params);
        return { id: '55555555-5555-7555-8555-555555555555' };
      }
      throw new Error(`unexpected one(): ${sql}`);
    },
  } as unknown as Tx;
  return { tx, inserted };
}

describe('the author’s read grant (REQ-280)', () => {
  it('grants the author read on a record their reach does not cover, capped at its classification', async () => {
    const { tx, inserted } = fakeTx({ [NOTE]: 'internal' }, 'public');
    await grantAuthorRead(tx, REQUEST, [created(NOTE)], {
      actionId: ACTION,
      effectiveAt: new Date(),
    });
    expect(inserted).toHaveLength(1);
    const [
      organization,
      kind,
      principal,
      capability,
      scope,
      ceiling,
      ,
      ,
      grantedBy,
      act,
      delegated,
      reason,
    ] = inserted[0]!;
    expect({
      organization,
      kind,
      principal,
      capability,
      scope,
      ceiling,
      grantedBy,
      act,
      delegated,
      reason,
    }).toEqual({
      organization: ORG,
      kind: 'person',
      principal: AUTHOR,
      capability: 'read',
      scope: NOTE,
      ceiling: 'internal',
      grantedBy: AUTHOR,
      act: ACTION,
      delegated: null,
      reason: AUTHOR_READ_REASON,
    });
  });

  it('grants nothing for a record the author’s reach already covers', async () => {
    const { tx, inserted } = fakeTx({ [NOTICE]: 'public' }, 'public');
    await grantAuthorRead(tx, REQUEST, [created(NOTICE)], {
      actionId: ACTION,
      effectiveAt: new Date(),
    });
    expect(inserted).toEqual([]);
  });

  it('grants nothing on a record somebody else created, even in the author’s own act', async () => {
    const { tx, inserted } = fakeTx({ [THEIRS]: 'internal' }, 'public');
    await grantAuthorRead(tx, REQUEST, [created(THEIRS, SOMEONE)], {
      actionId: ACTION,
      effectiveAt: new Date(),
    });
    expect(inserted).toEqual([]);
  });

  it('grants an upload’s author read on it, as on a capture', async () => {
    const { tx, inserted } = fakeTx({ [NOTICE]: 'internal' }, 'public');
    await grantAuthorRead(tx, REQUEST, [created(NOTICE, AUTHOR, 'artifact')], {
      actionId: ACTION,
      effectiveAt: new Date(),
    });
    expect(inserted.map((params) => params[4])).toEqual([NOTICE]);
  });

  it.each(['document_composition', 'qualification_pack', 'organization_overview', 'baseline'])(
    'grants nothing on a %s record, which can show records its author may not read',
    async (objectType) => {
      const { tx, inserted } = fakeTx({ [THEIRS]: 'internal' }, 'public');
      await grantAuthorRead(tx, REQUEST, [created(THEIRS, AUTHOR, objectType)], {
        actionId: ACTION,
        effectiveAt: new Date(),
      });
      expect(inserted).toEqual([]);
    },
  );

  it('says so, rather than leave a created record its author cannot see', async () => {
    const { tx } = fakeTx({}, 'public');
    await expect(
      grantAuthorRead(tx, REQUEST, [created(NOTE)], { actionId: ACTION, effectiveAt: new Date() }),
    ).rejects.toThrow(/which its author cannot see/);
  });
});
