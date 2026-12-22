import { describe, expect, it } from 'vitest';
import { AGENT_ACTS, agentAct, draftAgentAct } from './agent-acts.js';

describe('the closed list of agent acts', () => {
  it('names no act an agent may never perform or record', () => {
    const names = AGENT_ACTS.map((entry) => entry.act);
    for (const forbidden of [
      'verify_record',
      'set_verification_policy',
      'propose_act',
      'resolve_act_proposal',
      'grant_access',
      'correct_record',
      // Qualification: an agent may submit evidence for its person, never decide on it.
      'credit_qualification_evidence',
      'accept_qualification',
      'assign_qualification',
      'withdraw_qualification',
      'supersede_qualification',
      // KF-ADR-0044: creating a work list, and the grant it carries, is the person's own act.
      'create_work_list',
    ]) {
      expect(names).not.toContain(forbidden);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  it('lets an agent file, note, close and reopen a work item, one act each (KF-ADR-0044)', () => {
    const items = AGENT_ACTS.filter((entry) => entry.act.endsWith('_work_item'));
    expect(items.map((entry) => [entry.act, entry.disposition, entry.targetKind])).toEqual([
      ['open_work_item', 'submit', 'work_list'],
      ['update_work_item', 'submit', 'work_item'],
      ['close_work_item', 'submit', 'work_item'],
      ['reopen_work_item', 'submit', 'work_item'],
    ]);
    const close = draftAgentAct(agentAct('close_work_item')!, {
      targetIds: ['01930000-0000-7000-8000-0000000000aa'],
      fields: { resolution: 'withdrawn' },
      reason: 'not reproducible on rev C',
    });
    expect(close.ready).toBe(true);
    expect(close.reason).toBe('not reproducible on rev C');
  });

  it('drafts the fields a person would fill, and says what is missing', () => {
    const draft = draftAgentAct(agentAct('create_initiative')!, {
      fields: { title: 'Bench automation', surprise: 1 },
    });
    expect(draft.ready).toBe(false);
    expect(draft.fields.map((field) => field.name)).toEqual([
      'title',
      'objective',
      'sponsor_id',
      'project_code',
      'classification',
    ]);
    expect(draft.problems).toEqual(
      expect.arrayContaining([
        'objective: required',
        'sponsor_id: required',
        'surprise: not a field of create_initiative',
      ]),
    );
  });

  it('requires a reason and one target where the act does', () => {
    const draft = draftAgentAct(agentAct('promote_observation')!, {});
    expect(draft.disposition).toBe('propose');
    expect(draft.problems.join()).toMatch(/exactly one observation/);
    expect(draft.problems.join()).toMatch(/reason/);
  });

  it('is ready when complete, and carries only the act’s own fields', () => {
    const draft = draftAgentAct(agentAct('record_observation')!, {
      fields: { body: 'rail at 3.29 V', tags: ['bench'] },
    });
    expect(draft.ready).toBe(true);
    expect(draft.payload).toEqual({ body: 'rail at 3.29 V', tags: ['bench'] });
  });
});
