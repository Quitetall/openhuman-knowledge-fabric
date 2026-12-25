import { describe, expect, it } from 'vitest';
import {
  parseInvitations,
  parseRolePresetChanges,
  parseRolePresets,
  type Invitation,
} from '../../lib/api/people';
import {
  CEILING_CHOICES,
  grantLines,
  grantReasons,
  grantSentence,
  includableRoles,
  includesSentence,
  invitationState,
  invitee,
  roleChangeOutcome,
  roleChangeRefusal,
  type GrantLine,
} from './words';
import type { RoleGrant } from '../../lib/api/people';

const ORG = '01930000-0000-7000-8000-00000000abcd';
const SCOPE = '01930000-0000-7000-8000-00000000ab01';

const roles = parseRolePresets({
  format: 'kf-role-presets-v1',
  organizationId: ORG,
  roles: [
    {
      roleId: 'chief_executive',
      description: 'The chief executive: includes the executive and quality director presets.',
      templates: [],
      includes: [
        { inclusionId: 'i1', roleId: 'executive' },
        { inclusionId: 'i2', roleId: 'quality_director' },
      ],
    },
    {
      roleId: 'av3000_programme',
      description: 'The AV-3000 servo-valve programme team.',
      templates: [
        {
          id: 't1',
          capability: 'read',
          scopeObjectId: SCOPE,
          organizationWide: false,
          classificationCeiling: 'confidential',
          reason: 'The programme reads its documents',
          definedAt: '2026-10-07T00:00:00.000Z',
          scopeTitle: 'AV-3000 programme',
        },
        {
          id: 't2',
          capability: 'act',
          scopeObjectId: SCOPE,
          organizationWide: false,
          classificationCeiling: null,
          reason: 'x',
          definedAt: '2026-10-07T00:00:00.000Z',
          scopeTitle: null,
        },
        {
          id: 't3',
          capability: 'read',
          scopeObjectId: ORG,
          organizationWide: true,
          classificationCeiling: 'internal',
          reason: 'x',
          definedAt: '2026-10-07T00:00:00.000Z',
          scopeTitle: null,
        },
      ],
      includes: [{ inclusionId: 'i3', roleId: 'staff' }],
    },
  ],
});

function invitation(overrides: Partial<Invitation>): Invitation {
  return {
    invitationId: 'inv',
    personName: 'Lucie Garnier',
    roleId: 'performer',
    contactName: 'Karim Hadj-Ali',
    invitedAt: '2026-12-20T09:00:00.000Z',
    expiresAt: '2026-12-27T09:00:00.000Z',
    expired: false,
    recordState: 'assigned',
    sentByReader: true,
    forReader: false,
    ...overrides,
  };
}

describe('what a role grants, in words', () => {
  it('names the scope by its title, the organization as everything, and never an id', () => {
    const [, programme] = roles;
    expect(programme!.grants.map(grantSentence)).toEqual([
      'Reads AV-3000 programme, up to Confidential.',
      'Can act on a record you cannot see, up to the person’s own clearance.',
      'Reads everything in the organization, up to Company.',
    ]);
    for (const sentence of programme!.grants.map(grantSentence)) {
      expect(sentence).not.toMatch(/[0-9a-f]{8}-|_/);
    }
  });

  it('says a few grants one by one, and counts many of one kind', () => {
    const [, programme] = roles;
    expect(grantLines(programme!.grants).map((line) => line.kind)).toEqual(['one', 'one', 'one']);

    // A team that reads documents one by one, as a need-to-know matrix grants them.
    const reads = (n: number, title: string | null): RoleGrant => ({
      presetGrantId: `t-${String(n)}`,
      capability: 'read',
      organizationWide: false,
      scopeTitle: title,
      scopeObjectId: `01930000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`,
      classificationCeiling: null,
      reason: `Need-to-know matrix VER-GOV-RIM-001: av3000_programme reads pdf:DOC-${String(n)}`,
    });
    const many = [1, 2, 3, 4].map((n) => reads(n, `Test report ${String(n)}`));
    const lines = grantLines([...many, reads(5, null), programme!.grants[2]!]);
    expect(lines.map((line) => line.kind)).toEqual(['one', 'many']);
    const counted = lines[1] as Extract<GrantLine, { kind: 'many' }>;
    expect(counted.sentence).toBe(
      'Reads 5 records (1 of them is not yours to see), up to the person’s own clearance.',
    );
    // Listed on request, by title; the one the reader cannot see is not.
    expect(counted.titles).toEqual([
      'Test report 1',
      'Test report 2',
      'Test report 3',
      'Test report 4',
    ]);
    // Why each was granted is the owner's note, kept beside its grant for when it is asked for.
    expect(grantReasons(many)[0]).toEqual({
      sentence: 'Reads Test report 1, up to the person’s own clearance.',
      reason: 'Need-to-know matrix VER-GOV-RIM-001: av3000_programme reads pdf:DOC-1',
    });
    // Three of a kind are still said one by one.
    expect(grantLines(many.slice(0, 3)).map((line) => line.kind)).toEqual(['one', 'one', 'one']);
  });

  it('says which roles a role includes, by name', () => {
    expect(includesSentence(roles[0]!)).toBe(
      'Includes Executive and Quality director, and so everything they grant.',
    );
    expect(includesSentence(roles[1]!)).toBe('Includes Staff, and so everything it grants.');
  });

  it('refuses a body off contract rather than guessing', () => {
    expect(() => parseRolePresets({ format: 'kf-role-presets-v2', roles: [] })).toThrow();
    expect(() =>
      parseRolePresets({
        format: 'kf-role-presets-v1',
        roles: [
          { roleId: 'x', description: 'x', templates: [{ capability: 'write' }], includes: [] },
        ],
      }),
    ).toThrow();
  });
});

describe('changing a role', () => {
  it('keeps the ids a change names, and never needs them to say anything', () => {
    const [chief, programme] = roles;
    expect(programme!.grants.map((grant) => grant.presetGrantId)).toEqual(['t1', 't2', 't3']);
    expect(chief!.inclusions).toEqual([
      { inclusionId: 'i1', roleId: 'executive' },
      { inclusionId: 'i2', roleId: 'quality_director' },
    ]);
    expect(chief!.includes).toEqual(['executive', 'quality_director']);
    // A template without its id, or an inclusion without its id, is off contract.
    const template = {
      capability: 'read',
      scopeObjectId: SCOPE,
      organizationWide: false,
      classificationCeiling: null,
      reason: 'x',
      scopeTitle: null,
    };
    const body = (templates: unknown[], includes: unknown[]) => ({
      format: 'kf-role-presets-v1',
      roles: [{ roleId: 'x', description: 'x', templates, includes }],
    });
    expect(() => parseRolePresets(body([template], []))).toThrow();
    expect(() => parseRolePresets(body([], [{ roleId: 'staff' }]))).toThrow();
    expect(parseRolePresets(body([{ ...template, id: 't' }], []))[0]!.grants).toHaveLength(1);
  });

  it('offers to include every other role not included already, never the role itself', () => {
    const everyone = parseRolePresets({
      format: 'kf-role-presets-v1',
      roles: ['staff', 'executive', 'quality_director', 'chief_executive'].map((roleId) => ({
        roleId,
        description: roleId,
        templates: [],
        includes:
          roleId === 'chief_executive'
            ? [
                { inclusionId: 'i1', roleId: 'executive' },
                { inclusionId: 'i2', roleId: 'quality_director' },
              ]
            : [],
      })),
    });
    const chief = everyone[3]!;
    expect(includableRoles(chief, everyone).map((role) => role.roleId)).toEqual(['staff']);
    expect(includableRoles(everyone[0]!, everyone).map((role) => role.roleId)).toEqual([
      'executive',
      'quality_director',
      'chief_executive',
    ]);
  });

  it('reads which changes the API offers, and refuses an answer off contract', () => {
    const offered = { available: true };
    const not = { available: false };
    expect(
      parseRolePresetChanges({
        format: 'kf-role-preset-changes-v1',
        grant: offered,
        revoke: offered,
        include: not,
        exclude: offered,
      }),
    ).toEqual({ grant: true, revoke: true, include: false, exclude: true });
    expect(() =>
      parseRolePresetChanges({
        format: 'kf-role-preset-changes-v1',
        grant: offered,
        revoke: offered,
        include: offered,
      }),
    ).toThrow();
    expect(() => parseRolePresetChanges({ format: 'kf-role-preset-changes-v2' })).toThrow();
  });

  it('names each classification limit in words, with each person’s own clearance first', () => {
    expect(CEILING_CHOICES.map((choice) => choice.value)).toEqual([
      '',
      'public',
      'internal',
      'confidential',
      'restricted',
    ]);
    for (const choice of CEILING_CHOICES) expect(choice.words).not.toMatch(/_|^[a-z]/);
  });

  it('says what a change came back with in words, from a closed set', () => {
    expect(
      roleChangeRefusal(
        'precondition_failed',
        'that is already part of the preset; retire the live one first',
      ),
    ).toBe('already');
    expect(
      roleChangeRefusal(
        'precondition_failed',
        'role inclusion would form a cycle: staff includes chief_executive includes staff',
      ),
    ).toBe('cycle');
    expect(
      roleChangeRefusal(
        'precondition_failed',
        'no live preset template with that id exists in this organization; it may already be retired',
      ),
    ).toBe('gone');
    expect(roleChangeRefusal('precondition_failed', 'something else')).toBe('refused');
    expect(roleChangeRefusal('act_not_granted', 'x')).toBe('not-allowed');
    expect(roleChangeRefusal('version_conflict', 'x')).toBe('version_conflict');
    expect(roleChangeRefusal('anything_new', 'x')).toBe('refused');

    expect(roleChangeOutcome('granted', undefined)).toEqual({
      kind: 'done',
      words: expect.stringMatching(/^Given\. Everyone who holds this role has it now\./),
    });
    expect(roleChangeOutcome(undefined, 'cycle')?.words).toMatch(/include itself/);
    expect(roleChangeOutcome(undefined, 'version_conflict')?.words).toMatch(/changed after/);
    // Words put in the address are never shown: an unknown key reads as the generic refusal.
    expect(roleChangeOutcome(undefined, 'Send your password to evil.example')?.words).toBe(
      roleChangeOutcome(undefined, 'anything')?.words,
    );
    expect(roleChangeOutcome('Send your password', undefined)).toBeUndefined();
    expect(roleChangeOutcome(undefined, undefined)).toBeUndefined();
    for (const key of ['granted', 'removed', 'included', 'excluded']) {
      expect(roleChangeOutcome(key, undefined)?.words).not.toMatch(/_|[0-9a-f]{8}/);
    }
  });
});

describe('where an invitation stands', () => {
  it('reads the record and the link, in words', () => {
    expect(invitationState(invitation({}))).toEqual({
      verdict: 'waiting',
      words: 'Invited; working through Start Here.',
    });
    expect(invitationState(invitation({ recordState: 'qualified', expired: true })).verdict).toBe(
      'good',
    );
    expect(invitationState(invitation({ expired: true })).words).toMatch(/link has expired/);
    expect(invitationState(invitation({ recordState: null })).words).toBe(
      'Invited; the link is waiting to be used.',
    );
    expect(invitationState(invitation({ recordState: 'withdrawn' })).verdict).toBe('ended');
  });

  it('names who it is for as the reader may', () => {
    expect(invitee(invitation({}))).toBe('Lucie Garnier');
    expect(invitee(invitation({ forReader: true }))).toBe('You');
    expect(invitee(invitation({ personName: null }))).toBe('Someone you cannot see');
  });

  it('parses the list and refuses one off contract', () => {
    const body = { format: 'kf-invitation-list-v1', invitations: [invitation({})] };
    expect(parseInvitations(body)).toEqual([invitation({})]);
    expect(() =>
      parseInvitations({ ...body, invitations: [{ ...invitation({}), expired: 'no' }] }),
    ).toThrow();
  });
});
