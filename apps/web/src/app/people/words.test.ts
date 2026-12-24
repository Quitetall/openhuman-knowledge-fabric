import { describe, expect, it } from 'vitest';
import { parseInvitations, parseRolePresets, type Invitation } from '../../lib/api/people';
import { grantSentence, includesSentence, invitationState, invitee } from './words';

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
