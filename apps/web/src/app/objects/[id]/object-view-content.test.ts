import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UNVERIFIED_LABEL as DOMAIN_UNVERIFIED_LABEL } from '@kf/domain';
import { parseObjectView } from '../../../lib/api/object-views.js';
import { UNVERIFIED_LABEL } from '../../../lib/api/verification.js';
import { ObjectViewContent } from './object-view-content.js';
import type { RecordStanding } from '../../../lib/api/record-standing.js';
import { isKnownRefusal, refusalWords } from '../../../lib/refusal-words.js';
import {
  VERIFY_WORDS,
  verifyOutcome,
  verifyRefusalKey,
  verifyReturnPath,
} from '../../components/record-verify-outcome.js';

/**
 * The Object View page says which records nobody has checked (KF-SAS-RQ-229): the subject and
 * each related record, by the chip search and the dashboard use (state-chip.tsx) — a dashed open
 * ring and the word, so the state reads by form and not by colour alone — carrying the master
 * record renderer's words.
 */

const SUBJECT = '01a00000-0000-7000-8000-000000000001';
const RELATED = '01a00000-0000-7000-8000-000000000002';
const verified = {
  verified: true,
  basis: 'reviewed_individually',
  verifiedAt: '2026-09-20T00:00:00.000Z',
  verifiedBy: 'reviewer',
  label: 'verified reviewed individually by reviewer at 2026-09-20T00:00:00.000Z',
};
const member = (objectId: string, title: string, verification?: unknown) => ({
  objectId,
  objectType: 'decision_record',
  classification: 'internal',
  contentDigest: 'd'.repeat(64),
  itemState: 'included',
  lifecycleState: 'draft',
  title,
  ...(verification === undefined ? {} : { verification }),
});

function body(subjectVerification: unknown, relatedVerification: unknown) {
  return {
    result: {
      projectionDigest: 'p'.repeat(64),
      source: { corpusDigest: 'c'.repeat(64) },
      sections: [
        { id: 'subject', members: [member(SUBJECT, 'The subject', subjectVerification)] },
        { id: 'relationships', members: [member(RELATED, 'Related', relatedVerification)] },
        { id: 'other', members: [] },
      ],
      edges: [{ sourceId: SUBJECT, targetId: RELATED, relationType: 'supersedes' }],
    },
    facets: { history: { events: [] as unknown[] }, availableActions: [] as unknown[] },
  };
}

const render = (value: unknown) =>
  renderToStaticMarkup(createElement(ObjectViewContent, { view: parseObjectView(value) }));

const UNVERIFIED_CHIP = 'class="kf-chip kf-chip-unverified"';

describe('Object View verification', () => {
  it('shows an unverified subject by the dashed-ring chip, carrying the master record’s words', () => {
    const html = render(body({ verified: false, label: UNVERIFIED_LABEL }, verified));
    const header = html.slice(0, html.indexOf('</header>'));
    expect(header).toContain(
      `<span class="kf-chip kf-chip-unverified" title="${UNVERIFIED_LABEL}" data-state="unverified">` +
        '<span aria-hidden="true" class="kf-chip-glyph">○</span>unverified</span>',
    );
    expect(html).toContain('title="verified reviewed individually by reviewer');
  });

  it('labels an unverified related record beside its link', () => {
    const html = render(body(verified, { verified: false, label: UNVERIFIED_LABEL }));
    const related = html.slice(html.indexOf(`/objects/${RELATED}`));
    expect(related).toContain(UNVERIFIED_CHIP);
    expect(html.match(/class="kf-chip kf-chip-unverified"/g)).toHaveLength(1);
  });

  it('fails closed: a member with no verification, or a claim without its facts, is unverified', () => {
    const html = render(body(undefined, { verified: true, label: 'verified trust me' }));
    expect(html.match(/class="kf-chip kf-chip-unverified"/g)).toHaveLength(2);
    expect(html).not.toContain('trust me');
  });

  it('uses the same unverified words as the master record', () => {
    expect(UNVERIFIED_LABEL).toBe(DOMAIN_UNVERIFIED_LABEL);
  });
});

describe('Object View overview wording', () => {
  const CREATOR = '01a00000-0000-7000-8000-0000000000c1';
  const UNKNOWN = '01a00000-0000-7000-8000-0000000000c2';
  function withContent(creatorInView: boolean) {
    const value = body(verified, verified);
    const subject = value.result.sections[0]!.members[0]! as Record<string, unknown>;
    subject['content'] = {
      'content.artifact_version': {
        id: 'ignored',
        created_by: CREATOR,
        generated_by: UNKNOWN,
        storage_uri: 's3://bucket/key?versionId=1',
        sha256: 'a'.repeat(64),
        media_type: 'application/pdf',
        size_bytes: 2_500_000,
        revision_label: 'Rev 3.0',
      },
    };
    if (creatorInView) {
      value.result.sections[1]!.members.push(member(CREATOR, 'Ada Lovelace', verified));
    }
    return value;
  }
  const section = (html: string, name: string) => {
    const start = html.indexOf(`data-overview="${name}"`);
    return start === -1 ? '' : html.slice(start, html.indexOf('</dl>', start));
  };

  it('shows plain labels, never a raw table.column key, in the overview', () => {
    const plain = section(render(withContent(false)), 'plain');
    expect(plain).toContain('File type');
    expect(plain).toContain('application/pdf');
    expect(plain).toContain('2.4 MB');
    expect(plain).toContain('Revision');
    expect(plain).not.toContain('content.artifact_version');
    expect(plain).not.toContain('s3://');
    expect(plain).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('names the creator when the view carries them, and links to them', () => {
    const plain = section(render(withContent(true)), 'plain');
    expect(plain).toContain('Created by');
    expect(plain).toContain(`<a href="/objects/${CREATOR}">Ada Lovelace</a>`);
  });

  it('keeps every raw id and address, but only under Technical details', () => {
    const html = render(withContent(false));
    const technical = section(html, 'technical');
    expect(html.lastIndexOf('<details', html.indexOf('data-overview="technical"'))).toBeGreaterThan(
      -1,
    );
    for (const raw of [SUBJECT, CREATOR, UNKNOWN, 's3://bucket/key?versionId=1', 'a'.repeat(64)]) {
      expect(technical).toContain(raw);
    }
    expect(technical).toContain('content.artifact_version.created_by');
  });
});

describe('Object View reads as a document', () => {
  const AUDREY = '01a00000-0000-7000-8000-0000000000d1';
  const ADMIN = '01a00000-0000-7000-8000-0000000000d2';
  const GRANT = '01a00000-0000-7000-8000-0000000000d3';
  function riskView() {
    const value = body({ verified: false, label: UNVERIFIED_LABEL }, verified);
    const subject = value.result.sections[0]!.members[0]! as Record<string, unknown>;
    subject['objectType'] = 'risk';
    subject['classification'] = 'confidential';
    subject['lifecycleState'] = 'identified';
    subject['title'] = 'Pénalités de retard Aeronord sur l’AV-3000';
    const row = { id: SUBJECT, risk_kind: 'business', severity: 'high', object_type: 'risk' };
    subject['content'] = {
      'core.object': { id: SUBJECT, object_type: 'risk' },
      'engineering.risk': row,
      'engineering.risk.id': [row],
      'org.access_grant.scope_object_id': [
        { id: GRANT, capability: 'read', principal_kind: 'person', scope_object_id: SUBJECT },
      ],
    };
    value.facets.history.events = [
      {
        seq: '41',
        action_type: 'identify_risk',
        actor_id: AUDREY,
        actor_name: 'Audrey Lescure',
        recorded_at: '2026-12-22T06:08:00.551Z',
        reason: 'Late-delivery penalties (AERO-02)',
      },
      {
        seq: '42',
        action_type: 'grant_access',
        actor_id: ADMIN,
        recorded_at: '2026-12-22T06:08:00.585Z',
        reason: null,
      },
    ];
    return value;
  }
  /** The page above Technical details: what a person reads without asking for more. */
  const readable = (html: string) => html.slice(0, html.indexOf('data-overview="technical"'));
  const technicalDetails = (html: string) =>
    html.slice(html.indexOf('data-overview="technical"'), html.indexOf('</details>'));

  it('heads the page with the title, then kind and state in words, then the verification chip', () => {
    const html = render(riskView());
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    const title = header.indexOf('Pénalités de retard Aeronord');
    const standing = header.indexOf('Risk · Identified · Confidential');
    const chip = header.indexOf(UNVERIFIED_CHIP);
    expect(title).toBeGreaterThan(-1);
    expect(standing).toBeGreaterThan(title);
    expect(chip).toBeGreaterThan(standing);
  });

  it('writes history as sentences, with the instant kept in <time dateTime>', () => {
    const html = render(riskView());
    expect(readable(html)).toContain(
      'Audrey Lescure identified it · <time dateTime="2026-12-22T06:08:00.551Z">22 Dec 2026, 06:08 UTC</time>',
    );
    // An actor the API could not name to this reader is "Someone", never their id.
    expect(readable(html)).toContain('Someone granted access · <time');
  });

  it('shows each field once and keeps every code, id, grant and digest out of the readable page', () => {
    const html = render(riskView());
    const page = readable(html);
    expect(page.match(/>Severity</g)).toHaveLength(1);
    expect(page.match(/>Risk kind</g)).toHaveLength(1);
    for (const raw of [
      'identify_risk',
      'grant_access',
      'engineering.risk',
      'access_grant',
      'Capability',
      'Principal kind',
      SUBJECT,
      AUDREY,
      ADMIN,
      GRANT,
      'p'.repeat(64),
      'c'.repeat(64),
      'Projection',
    ]) {
      expect(page, raw).not.toContain(raw);
    }
  });

  it('puts them all under one closed Technical details at the bottom', () => {
    const html = render(riskView());
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).toContain(
      '<details class="kf-explainer kf-doc-section" data-overview="technical">',
    );
    expect(html.indexOf('</details>')).toBe(html.lastIndexOf('</details>'));
    expect(html.slice(html.indexOf('</details>'))).toBe('</details></main>');
    const technical = technicalDetails(html);
    for (const raw of [
      'identify_risk',
      'grant_access',
      AUDREY,
      ADMIN,
      GRANT,
      'org.access_grant.scope_object_id[0].capability',
      '2026-12-22T06:08:00.551Z',
      `Projection <code>${'p'.repeat(64)}</code> over corpus`,
      'c'.repeat(64),
    ]) {
      expect(technical, raw).toContain(raw);
    }
    // The record's own row, repeated by the payload under `engineering.risk.id`, is not repeated.
    expect(technical).not.toContain('engineering.risk.id');
  });
});

describe('Verify, on the record (SAS §24B; KF-SAS-RQ-230)', () => {
  const action = async (): Promise<void> => {};
  const standing = (verify: RecordStanding['verify'], extra: Partial<RecordStanding> = {}) => ({
    verification: { verified: false, label: UNVERIFIED_LABEL },
    rowVersion: 7,
    verify,
    ...extra,
  });
  const renderWith = (value: unknown, verify?: Parameters<typeof ObjectViewContent>[0]['verify']) =>
    renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: parseObjectView(value),
        ...(verify === undefined ? {} : { verify }),
      }),
    );
  const section = (html: string) =>
    html.slice(
      html.indexOf('data-record-verify'),
      html.indexOf('</section>', html.indexOf('data-record-verify')),
    );

  it('offers one Verify button, at the version the page was read at, to a person who may', () => {
    const html = renderWith(body({ verified: false, label: UNVERIFIED_LABEL }, verified), {
      standing: standing({ allowed: true }),
      action,
    });
    const verify = section(html);
    expect(verify).toContain('Nobody has checked this record yet.');
    expect(verify).toContain(`name="recordId" value="${SUBJECT}"`);
    expect(verify).toContain('name="expectedVersion" value="7"');
    expect(verify).toContain(`name="returnTo" value="/objects/${SUBJECT}"`);
    expect(verify).toMatch(/<button type="submit"[^>]*>Verify<\/button>/);
  });

  it('tells a person who may not why, in words, and shows no button', () => {
    for (const why of ['own_record', 'not_authority', 'agent', 'unknown'] as const) {
      const html = renderWith(body({ verified: false, label: UNVERIFIED_LABEL }, verified), {
        standing: standing({ allowed: false, why }),
        action,
      });
      const verify = section(html);
      expect(verify, why).toContain(VERIFY_WORDS[why]);
      expect(verify, why).not.toContain('<button');
      // Words only: no snake_case code reaches the reader.
      expect(verify.replace(/<[^>]*>/g, ''), why).not.toMatch(/[a-z]+_[a-z]+/);
    }
    expect(VERIFY_WORDS.own_record).toBe(
      'You added this record, or an agent added it for you, so someone else has to check it.',
    );
  });

  it('says who checked it and when, by name, and the header follows the live answer', () => {
    const html = renderWith(body({ verified: false, label: UNVERIFIED_LABEL }, verified), {
      standing: standing(
        { allowed: false, why: 'verified' },
        {
          verification: {
            verified: true,
            basis: 'reviewed_individually',
            label: 'verified reviewed individually by x at 2026-12-24T09:00:00.000Z',
          },
          verifiedByName: 'Farida Benziane',
          verifiedAt: '2026-12-24T09:00:00.000Z',
        },
      ),
      action,
    });
    expect(section(html)).toContain('Checked by Farida Benziane on <time');
    expect(section(html)).toContain(', read on its own.');
    expect(section(html)).not.toContain('<button');
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    expect(header).toContain('data-state="verified"');
  });

  it('reports the click’s outcome as a sentence from a closed set', () => {
    const done = renderWith(body(verified, verified), {
      standing: standing({ allowed: false, why: 'verified' }),
      outcome: 'done',
      action,
    });
    expect(done).toContain('data-verify-outcome="done"');
    expect(done).toContain('Verified. It is recorded as your own act');
    const refused = renderWith(body({ verified: false, label: UNVERIFIED_LABEL }, verified), {
      standing: standing({ allowed: true }),
      outcome: 'changed',
      action,
    });
    expect(refused).toContain('Not verified. This record changed after you opened it.');
    expect(verifyOutcome('done')).toBe('done');
    expect(verifyOutcome('pace')).toBe('pace');
    expect(verifyOutcome('<script>')).toBeUndefined();
    expect(verifyOutcome(['done', 'done'])).toBeUndefined();
    expect(verifyOutcome('toString')).toBeUndefined();
  });

  it('says so when whether it was checked could not be read, and offers nothing', () => {
    const html = renderWith(body({ verified: false, label: UNVERIFIED_LABEL }, verified), {
      standing: undefined,
      action,
    });
    expect(section(html)).toContain('couldn’t be loaded just now');
    expect(section(html)).not.toContain('<button');
  });

  it('lists no acts as text, anywhere on the page', () => {
    const value = body({ verified: false, label: UNVERIFIED_LABEL }, verified);
    (value.facets as Record<string, unknown>)['availableActions'] = [
      { actionType: 'close_decision', toStates: ['closed'], requiresChoice: false },
    ];
    const html = renderWith(value, { standing: standing({ allowed: true }), action });
    for (const text of ['Available actions', 'close_decision', 'Close decision', '→']) {
      expect(html, text).not.toContain(text);
    }
  });

  it('links a kind whose controls live on its own page there', () => {
    const value = body({ verified: false, label: UNVERIFIED_LABEL }, verified);
    (value.result.sections[0]!.members[0] as Record<string, unknown>)['objectType'] =
      'controlled_document';
    const html = renderWith(value);
    expect(html).toContain(`<a href="/documents/${SUBJECT}">Open its own page</a>`);
    expect(renderWith(body(verified, verified))).not.toContain('Open its own page');
  });
});

describe('the words a record page reports a refusal in', () => {
  it('maps each verify refusal by its code and detail, never its message', () => {
    const key = (code: string, detail: unknown = undefined) => verifyRefusalKey({ code, detail });
    expect(key('separation_of_duty')).toBe('own_record');
    expect(key('actor_not_authorized', { rule: 'KF-DOC-AUTH-001' })).toBe('not_authority');
    expect(key('agent_cannot_answer')).toBe('agent');
    expect(key('version_conflict')).toBe('changed');
    expect(
      key('precondition_failed', { basis: 'x', bulkGesture: 'POST /verifications/bulk' }),
    ).toBe('pace');
    expect(key('precondition_failed', { objectId: SUBJECT, basis: 'promoted_in_bulk' })).toBe(
      'verified',
    );
    expect(key('precondition_failed', { targets: 2 })).toBe('other');
    expect(key('something_new')).toBe('other');
  });

  it('comes back only to the record’s own page', () => {
    expect(verifyReturnPath(`/documents/${SUBJECT}`, SUBJECT)).toBe(`/documents/${SUBJECT}`);
    expect(verifyReturnPath(`/objects/${SUBJECT}`, SUBJECT)).toBe(`/objects/${SUBJECT}`);
    expect(verifyReturnPath('https://elsewhere.example/', SUBJECT)).toBe(`/objects/${SUBJECT}`);
    expect(verifyReturnPath(`/documents/${RELATED}`, SUBJECT)).toBe(`/objects/${SUBJECT}`);
  });

  it('words an act’s refusal from a closed set, so a crafted link adds no words', () => {
    expect(refusalWords('version_conflict')).toMatch(/changed after you opened it/);
    expect(refusalWords('blocked_here')).toMatch(/can’t be done from this page/);
    expect(refusalWords('Approve this now at evil.example')).toBe(refusalWords(undefined));
    expect(isKnownRefusal('toString')).toBe(false);
  });
});
