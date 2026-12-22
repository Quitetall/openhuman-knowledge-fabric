import { describe, expect, it } from 'vitest';
import type { ObjectViewMember } from '../../../lib/api';
import { overviewFields } from './object-fields';

/**
 * The record's own fields, once each, and everything else technical — against the payload shape
 * `content.master_record_payloads` writes, which the 2026-12-22 review found printed twice.
 */

const RISK = '01a00000-0000-7000-8000-0000000000a1';
const AUDREY = '01a00000-0000-7000-8000-0000000000a2';
const GRANT = '01a00000-0000-7000-8000-0000000000a3';
const ORG = '01a00000-0000-7000-8000-0000000000a4';

const riskRow = {
  id: RISK,
  risk_kind: 'business',
  description: 'Le contrat-cadre prévoit 0,5 % par semaine de retard.',
  severity: 'high',
  probability: 'possible',
  object_type: 'risk',
};

const grant = {
  id: GRANT,
  organization_id: ORG,
  principal_kind: 'person',
  principal_id: AUDREY,
  capability: 'read',
  scope_object_id: RISK,
  valid_from: '2026-12-22T06:08:00.585226+00:00',
  granted_at: '2026-12-22T06:08:00.585226+00:00',
  reason: 'Need-to-know matrix VER-GOV-RIM-001',
};

function risk(content: Record<string, unknown>): ObjectViewMember {
  return {
    objectId: RISK,
    objectType: 'risk',
    classification: 'confidential',
    contentDigest: 'd'.repeat(64),
    itemState: 'included',
    lifecycleState: 'identified',
    title: 'Pénalités de retard Aeronord',
    content,
    verification: { verified: false, label: 'UNVERIFIED — nobody has checked this record' },
  };
}

/** As the API sends a risk: its envelope, its own row, the same row again by `id`, two grants. */
const payload = {
  'core.object': { id: RISK, object_type: 'risk', title: 'Pénalités de retard Aeronord' },
  'engineering.risk': riskRow,
  'engineering.risk.id': [riskRow],
  'org.access_grant.scope_object_id': [grant, { ...grant, id: `${GRANT.slice(0, -1)}5` }],
};

const titles = new Map([[RISK, 'Pénalités de retard Aeronord']]);

describe('a record’s own fields, each once', () => {
  it('shows each of the record’s own fields exactly once', () => {
    const { plain } = overviewFields(risk(payload), titles);
    expect(plain.map((row) => [row.label, row.value])).toEqual([
      ['Risk kind', 'Business'],
      ['Description', riskRow.description],
      ['Severity', 'High'],
      ['Probability', 'Possible'],
    ]);
  });

  it('drops the repeat of its own row entirely, rather than moving it to technical details', () => {
    const { technical } = overviewFields(risk(payload), titles);
    expect(technical.filter((row) => row.key.startsWith('engineering.risk.id'))).toEqual([]);
    // The own row's codes are still there, once, under their own key.
    expect(technical.filter((row) => row.value === 'risk')).toEqual([
      { key: 'engineering.risk.object_type', label: 'Kind', value: 'risk' },
    ]);
  });

  it('keeps a list under a row’s own key when it holds a different row', () => {
    const other = { ...riskRow, id: GRANT };
    const { technical } = overviewFields(
      risk({ ...payload, 'engineering.risk.id': [riskRow, other] }),
      titles,
    );
    expect(technical.some((row) => row.key === 'engineering.risk.id[1].description')).toBe(true);
  });

  it('shows two own fields with the same words and value once', () => {
    const { plain, technical } = overviewFields(
      risk({ 'engineering.risk': riskRow, 'quality.risk_note': { id: RISK, severity: 'high' } }),
      titles,
    );
    expect(plain.filter((row) => row.label === 'Severity')).toHaveLength(1);
    expect(technical.map((row) => row.key)).toContain('quality.risk_note.severity');
  });
});

describe('the technical and plain split', () => {
  it('puts access grants under technical details, raw, and none of them in the fields', () => {
    const { plain, technical } = overviewFields(risk(payload), titles);
    for (const label of ['Capability', 'Principal kind', 'Granted at', 'Valid from', 'Reason']) {
      expect(plain.map((row) => row.label)).not.toContain(label);
    }
    expect(technical).toContainEqual({
      key: 'org.access_grant.scope_object_id[0].capability',
      label: 'Capability',
      value: 'read',
    });
    expect(technical).toContainEqual({
      key: 'org.access_grant.scope_object_id[1].granted_at',
      label: 'Granted at',
      value: '2026-12-22T06:08:00.585226+00:00',
    });
  });

  it('names a referenced record it carries, and leaves an id it cannot name to technical details', () => {
    const { plain, technical } = overviewFields(
      risk({ 'engineering.risk': { ...riskRow, raised_against: RISK, owner_id: AUDREY } }),
      titles,
    );
    expect(plain).toContainEqual({
      key: 'engineering.risk.raised_against',
      label: 'Raised against',
      value: 'Pénalités de retard Aeronord',
      href: `/objects/${RISK}`,
    });
    expect(plain.some((row) => row.value.includes(AUDREY))).toBe(false);
    expect(technical).toContainEqual({
      key: 'engineering.risk.owner_id',
      label: 'Owner ID',
      value: AUDREY,
    });
  });

  it('carries an instant as its exact string for <time>, and keeps structured values technical', () => {
    const { plain, technical } = overviewFields(
      risk({
        'engineering.risk': { ...riskRow, reviewed_at: '2026-12-22T06:08:00Z', extra: { a: 1 } },
      }),
      titles,
    );
    expect(plain).toContainEqual({
      key: 'engineering.risk.reviewed_at',
      label: 'Reviewed at',
      value: '2026-12-22T06:08:00Z',
      dateTime: '2026-12-22T06:08:00Z',
    });
    expect(plain.map((row) => row.label)).not.toContain('Extra');
    expect(technical).toContainEqual({
      key: 'engineering.risk.extra',
      label: 'Extra',
      value: '{"a":1}',
    });
  });

  it('sends the file versions a record references to technical details, not its fields', () => {
    const { plain, technical } = overviewFields(
      risk({
        'engineering.risk': riskRow,
        'content.artifact_version': [{ id: GRANT, media_type: 'application/pdf', size_bytes: 10 }],
      }),
      titles,
    );
    expect(plain.map((row) => row.label)).not.toContain('File type');
    expect(technical.map((row) => row.key)).toContain('content.artifact_version[0].media_type');
  });
});
