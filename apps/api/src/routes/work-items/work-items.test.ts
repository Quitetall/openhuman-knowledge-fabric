import { describe, expect, it } from 'vitest';
import { normalizeName, resolvePerson, type KnownPerson } from './people.js';
import type { ReportRow } from './queries.js';
import { buildReport, reportMarkdown } from './report.js';
import { actSentence, lastChangeSentence, type ActFacts } from './sentences.js';

const facts = (over: Partial<ActFacts>): ActFacts => ({
  actionType: 'update_work_item',
  actorName: 'Sophie Pélissier',
  parameters: {},
  reason: null,
  agent: null,
  assigneeName: null,
  duplicateRef: null,
  ...over,
});

describe('an act as a sentence', () => {
  it('says each act the way the item page shows it', () => {
    expect(actSentence(facts({ actionType: 'open_work_item' }))).toBe('Sophie Pélissier opened it');
    expect(actSentence(facts({ parameters: { note: 'Rev B\n unchanged' } }))).toBe(
      'Sophie Pélissier noted: Rev B unchanged',
    );
    expect(
      actSentence(
        facts({
          parameters: { assignee: 'x', category: 'a', note: 'needs a part' },
          assigneeName: 'Pauline Besson',
        }),
      ),
    ).toBe('Sophie Pélissier assigned Pauline Besson, set category A and noted: needs a part');
    expect(actSentence(facts({ parameters: { assignee: null, location: 'U55.2' } }))).toBe(
      'Sophie Pélissier unassigned it and set location U55.2',
    );
    expect(
      actSentence(
        facts({ actionType: 'close_work_item', parameters: { evidence: 'Rev B U55.5' } }),
      ),
    ).toBe('Sophie Pélissier closed it as fixed: Rev B U55.5');
    expect(
      actSentence(
        facts({
          actionType: 'close_work_item',
          parameters: { resolution: 'wontfix', evidence: 'cost exceeds the risk' },
        }),
      ),
    ).toBe("Sophie Pélissier closed it as won't fix: cost exceeds the risk");
    expect(
      actSentence(
        facts({
          actionType: 'close_work_item',
          parameters: { resolution: 'duplicate', duplicate_of: '2' },
          duplicateRef: 'SOMA-2',
        }),
      ),
    ).toBe('Sophie Pélissier closed it as a duplicate of SOMA-2');
    expect(
      actSentence(
        facts({
          actionType: 'close_work_item',
          parameters: { resolution: 'withdrawn' },
          reason: 'not a defect',
        }),
      ),
    ).toBe('Sophie Pélissier withdrew it: not a defect');
    expect(actSentence(facts({ actionType: 'reopen_work_item', reason: 'back on Rev C' }))).toBe(
      'Sophie Pélissier reopened it: back on Rev C',
    );
  });

  it('names an unseen actor Someone, and an agent that acted for the person', () => {
    expect(
      actSentence(facts({ actionType: 'open_work_item', actorName: null, agent: 'claude-code' })),
    ).toBe('Someone opened it (via claude-code)');
    expect(actSentence(facts({ actionType: 'verify_record' }))).toBe(
      'Sophie Pélissier verified it',
    );
  });

  it('cuts a last change to 140 characters with an ellipsis', () => {
    const long = lastChangeSentence(facts({ parameters: { note: 'x '.repeat(200) } }));
    expect([...long]).toHaveLength(140);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('@name', () => {
  const people: KnownPerson[] = [
    { id: '1', name: 'Pauline Besson', email: 'pbesson@veracier.test' },
    { id: '2', name: 'Paul Martin', email: null },
    { id: '3', name: 'Sébastien Bonnefoy', email: null },
    { id: '4', name: 'Pierre Bessonneau', email: 'pbessonneau@veracier.test' },
  ];
  const me = { id: '9', name: 'Sophie Pélissier' };
  const resolve = (raw: string) => resolvePerson(raw, people, me);

  it('is the caller for @me', () => {
    expect(resolve('me')).toEqual({ ok: true, id: '9', name: 'Sophie Pélissier' });
    expect(resolve('Me')).toMatchObject({ ok: true, id: '9' });
  });

  it('prefers an exact username, then an exact display name, then a unique prefix', () => {
    // "pbesson" is exactly Pauline's username, and a prefix of Pierre's: exact wins.
    expect(resolve('pbesson')).toMatchObject({ ok: true, id: '1' });
    expect(resolve('Pauline_Besson')).toMatchObject({ ok: true, id: '1' });
    expect(resolve('paul.m')).toMatchObject({ ok: true, id: '2' });
    expect(resolve('sebastien')).toMatchObject({ ok: true, id: '3' });
    expect(resolve('SÉBASTIEN.B')).toMatchObject({ ok: true, id: '3' });
  });

  it('takes a full name of several words, as the parser now gives it', () => {
    expect(resolve('Pauline Besson')).toEqual({ ok: true, id: '1', name: 'Pauline Besson' });
    expect(resolve('pauline  besson')).toMatchObject({ ok: true, id: '1' });
    expect(resolve('Sebastien Bonnefoy')).toMatchObject({ ok: true, id: '3' });
    // A unique prefix of the full name, and a two-word name that is a prefix of two people.
    expect(resolve('Pauline B')).toMatchObject({ ok: true, id: '1' });
    expect(resolve('Pierre Besson')).toMatchObject({ ok: true, id: '4' });
    expect(resolve('Paul Martin Jr')).toMatchObject({
      ok: false,
      reason: 'nobody called @Paul Martin Jr',
    });
  });

  it('refuses ambiguous and unknown names, naming the candidates', () => {
    // `message` refuses a line; `reason` is the short clause a warning says it with.
    expect(resolve('pa')).toEqual({
      ok: false,
      message:
        '@pa matches 2 people: Pauline Besson (@pbesson), Paul Martin (@paul.martin). ' +
        'Write more of the name.',
      reason: '@pa matches 2 people: Pauline Besson (@pbesson), Paul Martin (@paul.martin)',
    });
    expect(resolve('zed')).toEqual({
      ok: false,
      message: 'Nobody called @zed is visible to you in this organization.',
      reason: 'nobody called @zed',
    });
  });

  it('normalizes case, accents and separators alike', () => {
    expect(normalizeName('  Sébastien  Bonnefoy ')).toBe('sebastien.bonnefoy');
    expect(normalizeName('a_b-c.d e')).toBe('a.b.c.d.e');
  });
});

describe('the report', () => {
  const row = (over: Partial<ReportRow>): ReportRow => ({
    id: 'x',
    number: 1,
    title: 'Title',
    category: 'B',
    state: 'open',
    resolution: null,
    location: null,
    evidence: null,
    closing_evidence: null,
    closing_reason: null,
    duplicate_number: null,
    classification: 'public',
    assignee_id: null,
    assignee_name: null,
    closed_by_id: null,
    closed_by_name: null,
    note_at: null,
    note_actor_id: null,
    note_actor_name: null,
    note_act: null,
    note_parameters: null,
    note_reason: null,
    note_agent: null,
    note_assignee_name: null,
    ...over,
  });

  it('has a heading, a status line and three sections, open items by category', () => {
    const report = buildReport(
      { key: 'SOMA', title: 'Soma Rev B punch list' },
      [
        row({
          number: 1,
          category: 'A',
          state: 'closed',
          resolution: 'fixed',
          title: 'DRDY tied',
          closed_by_id: 'p',
          closed_by_name: 'Sébastien Bonnefoy',
          closing_evidence: 'pad 47 open',
        }),
        row({
          number: 3,
          category: 'A',
          title: 'U55 supply reversed',
          location: 'U55.2',
          assignee_id: 'q',
          assignee_name: 'Pauline Besson',
          evidence: 'DATASHEET: p3',
          note_at: new Date('2026-12-22T13:58:00Z'),
          note_actor_id: 's',
          note_actor_name: 'Sophie Pélissier',
          note_act: 'update_work_item',
          note_parameters: { note: 'Rev B unchanged' },
        }),
        row({ number: 4, category: 'B', title: 'GDTs in series' }),
        row({ number: 2, category: 'C', title: 'Bleed resistor' }),
        row({ number: 5, state: 'closed', resolution: 'duplicate', duplicate_number: 4 }),
        row({
          number: 9,
          state: 'closed',
          resolution: 'withdrawn',
          closing_reason: 'not a defect',
        }),
      ],
      new Date('2026-12-22T14:05:00Z'),
    );
    expect(reportMarkdown(report).split('\n')).toEqual([
      '# SOMA — Soma Rev B punch list',
      'Status at 22 Dec 2026, 14:05 UTC · 3 open (A 1 · B 1 · C 1) · 3 closed (fixed 1 · duplicate 1 · withdrawn 1)',
      '',
      '## Open',
      '- **SOMA-3** · A · U55 supply reversed — at U55.2 · @Pauline Besson',
      '  Evidence: DATASHEET: p3',
      '  Latest: Sophie Pélissier, 22 Dec 13:58 — noted: Rev B unchanged',
      '- **SOMA-4** · B · GDTs in series',
      '- **SOMA-2** · C · Bleed resistor',
      '',
      '## Closed',
      '- **SOMA-1** · A · DRDY tied — fixed by Sébastien Bonnefoy: pad 47 open',
      '',
      '## Duplicates and withdrawn',
      '- SOMA-5 → duplicate of SOMA-4 · SOMA-9 withdrawn: not a defect',
      '',
    ]);
  });

  it('shows a reopened item its reason, and a note after a reopen wins', () => {
    const latestOf = (over: Partial<ReportRow>): string[] =>
      reportMarkdown(
        buildReport({ key: 'SOMA', title: 'T' }, [row({ number: 4, ...over })], new Date(0)),
      )
        .split('\n')
        .filter((l) => l.startsWith('  Latest:'));
    expect(
      latestOf({
        note_at: new Date('2026-12-22T12:24:00Z'),
        note_actor_id: 'm',
        note_actor_name: 'Mathieu Roux',
        note_act: 'reopen_work_item',
        note_reason: 'wrong pin',
      }),
    ).toEqual(['  Latest: Mathieu Roux, 22 Dec 12:24 — reopened it: wrong pin']);
    // The query returns the newest text-bearing act, so a note after the reopen is what arrives.
    expect(
      latestOf({
        note_at: new Date('2026-12-22T12:40:00Z'),
        note_actor_id: 's',
        note_actor_name: 'Sophie Pélissier',
        note_act: 'update_work_item',
        note_parameters: { note: 'pin 3 rechecked' },
      }),
    ).toEqual(['  Latest: Sophie Pélissier, 22 Dec 12:40 — noted: pin 3 rechecked']);
    expect(latestOf({})).toEqual([]);
  });

  it('marks a duplicate whose defect has no open item: a closed root, or a loop', () => {
    const report = buildReport(
      { key: 'SOMAQ', title: 'T' },
      [
        // 12 is fixed; 13 repeats it; 14 repeats 13, so its root is 12 too.
        row({ number: 12, state: 'closed', resolution: 'fixed', closing_evidence: 'MEASURED: ok' }),
        row({ number: 13, state: 'closed', resolution: 'duplicate', duplicate_number: 12 }),
        row({ number: 14, state: 'closed', resolution: 'duplicate', duplicate_number: 13 }),
        // 15 and 16 were each closed as a duplicate of the other: nothing of the defect is open.
        row({ number: 15, state: 'closed', resolution: 'duplicate', duplicate_number: 16 }),
        row({ number: 16, state: 'closed', resolution: 'duplicate', duplicate_number: 15 }),
        // 18 is open, so its duplicates are fine; 21 is withdrawn.
        row({ number: 18 }),
        row({ number: 20, state: 'closed', resolution: 'duplicate', duplicate_number: 18 }),
        row({ number: 21, state: 'closed', resolution: 'withdrawn', closing_reason: 'not real' }),
        row({ number: 22, state: 'closed', resolution: 'duplicate', duplicate_number: 21 }),
      ],
      new Date(0),
    );
    const section = reportMarkdown(report).split('## Duplicates and withdrawn\n')[1]!;
    expect(section.trimEnd().slice(2).split(' · ')).toEqual([
      'SOMAQ-13 → duplicate of SOMAQ-12 (closed: fixed)',
      'SOMAQ-14 → duplicate of SOMAQ-13 → SOMAQ-12 (closed: fixed)',
      'SOMAQ-15 → duplicate of SOMAQ-16 → SOMAQ-15 (no open item: the duplicates loop)',
      'SOMAQ-16 → duplicate of SOMAQ-15 → SOMAQ-16 (no open item: the duplicates loop)',
      'SOMAQ-20 → duplicate of SOMAQ-18',
      'SOMAQ-22 → duplicate of SOMAQ-21 (closed: withdrawn)',
      'SOMAQ-21 withdrawn: not real',
    ]);
    expect(report.duplicates.find((d) => d.ref === 'SOMAQ-14')).toEqual({
      ref: 'SOMAQ-14',
      duplicateOf: 'SOMAQ-13',
      chain: ['SOMAQ-12'],
      root: { ref: 'SOMAQ-12', state: 'closed', resolution: 'fixed' },
      loop: false,
    });
    expect(report.duplicates.find((d) => d.ref === 'SOMAQ-15')).toMatchObject({
      root: null,
      loop: true,
    });
    expect(report.duplicates.find((d) => d.ref === 'SOMAQ-20')).toMatchObject({
      chain: [],
      root: { ref: 'SOMAQ-18', state: 'open' },
    });
  });

  it('says none for an empty section', () => {
    const text = reportMarkdown(buildReport({ key: 'NEW', title: 'Empty' }, [], new Date(0)));
    expect(text).toContain('· 0 open · 0 closed\n');
    expect(text.match(/^- none$/gm)).toHaveLength(3);
  });
});
