// Qualification packs in a real browser against a production build (harness.mjs; ADR 0038
// decisions 3, 6 and 13; SAS §24A): the list of packs, a pack's review page and the gestures it
// offers, each held to the house rule (house-rule.mjs) at 390 px and desktop width.
//
//   - the list names each pack by title, its standing in words, who drafted and approved it;
//   - a draft another person wrote offers Approve, which dispatches one
//     `approve_qualification_pack` act; the page then says who approved it;
//   - a draft the reader wrote offers nothing, and says another person approves it (KF-SAS-RQ-047);
//   - an approved pack offers Assign: the person and their contact are found by name and picked,
//     and one `assign_qualification` act names the pack, the person and the contact;
//   - a refusal comes back in words, without the database's rule code.
//
// The fixture API stands in for the Fabric's answers; what the API and the database decide is
// tests/database/qualification-packs.test.ts. Run with the other browser tests:
// `pnpm --filter @kf/web test:browser`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { PERSON_ID, startWeb } from './harness.mjs';
import { houseRuleProblems, navigationPaths } from './house-rule.mjs';

const THEIRS = '01900000-0000-7000-8000-0000000000e1';
const MINE = '01900000-0000-7000-8000-0000000000e2';
const SPEC = '01900000-0000-7000-8000-0000000000e3';
const KARIM = '01900000-0000-7000-8000-0000000000e4';
const PAULINE = '01900000-0000-7000-8000-0000000000e5';
const AUDREY = '01900000-0000-7000-8000-0000000000e6';
const DRAFTED = '2026-12-20T09:00:00.000Z';
/** The Véracier newcomer pack's key; its requirement keys are made from it. */
const NEWCOMER = 'veracier.av3000-newcomer';

const person = (personId, name) => ({ personId, name });

function revision(packId, { approved, mine }) {
  return {
    revision: 1,
    title: packId === THEIRS ? 'AV-3000 programme: your first weeks' : 'Goods-in inspection',
    ownerRole: 'quality_director',
    closing: 'on_evidence',
    acceptorRole: null,
    draftedBy: mine ? person(PERSON_ID, 'Farida Benziane') : person(KARIM, 'Karim Hadj-Ali'),
    draftedAt: DRAFTED,
    draftedByReader: mine,
    approvedBy: approved ? person(PERSON_ID, 'Farida Benziane') : null,
    approvedAt: approved ? '2026-12-21T10:00:00.000Z' : null,
    approvedByItsDrafter: false,
    digest: 'a'.repeat(64),
  };
}

function review(packId, approved) {
  const mine = packId === MINE;
  const latest = revision(packId, { approved, mine });
  return {
    format: 'kf-qualification-pack-review-v1',
    packId,
    key: mine ? 'veracier.goods-in' : NEWCOMER,
    title: latest.title,
    state: approved ? 'approved' : 'draft',
    revisions: [latest],
    parts: [],
    requirements: [
      {
        key: `${NEWCOMER}.specification`,
        revision: 1,
        part: 'role',
        stage: 'role_read_in',
        outcome: 'Has read specification SP-AV3000 Rev F before working on it.',
        mode: 'acknowledge',
        acceptedBy: 'self',
        mandatory: true,
        consequence: {
          kind: 'unreliable',
          statement: 'Work would be done against a revision the programme no longer builds to.',
        },
        resources: [
          {
            id: SPEC,
            revision: '4',
            authorityClass: 'normative',
            label: null,
            title: 'Spécification SP-AV3000 Rev F',
          },
        ],
        scope: null,
        gates: [],
        prerequisites: [],
        equivalentTo: [],
        formats: ['reading'],
        via: null,
      },
      {
        key: `${NEWCOMER}.leak-test`,
        revision: 1,
        part: 'role',
        stage: 'references',
        outcome: 'Knows where the pressure-tightness test of lot 2024-0312 is recorded.',
        mode: 'locate',
        acceptedBy: 'contact',
        mandatory: true,
        consequence: { kind: 'unsafe', statement: 'A leaking valve could leave the line.' },
        resources: [],
        scope: { objectId: SPEC, title: 'AeroValve AV-3000' },
        gates: ['contain_nonconformity'],
        prerequisites: [`${NEWCOMER}.specification`],
        equivalentTo: [],
        formats: [],
        via: null,
      },
    ],
    approve: approved
      ? { available: false, reason: 'not_a_draft' }
      : mine
        ? { available: false, reason: 'drafted_by_reader' }
        : { available: true, reason: null },
    assign: { available: approved },
  };
}

function peopleSearch(text) {
  const people = [
    [PAULINE, 'Pauline Besson'],
    [AUDREY, 'Audrey Lescure'],
  ].filter(([, name]) => name.toLowerCase().includes(text.toLowerCase()));
  const hits = people.map(([objectId, title]) => ({
    objectId,
    objectType: 'person',
    title,
    lifecycleState: 'active',
    classification: 'internal',
    rank: 1,
    matchedBy: 'full_text',
    verification: { verified: false, label: 'UNVERIFIED — nobody has checked this record' },
  }));
  return {
    ranked: {
      ranking: 'kf.fused.rrf.v2(k=60)',
      hits: hits.map((h, i) => ({
        ...h,
        rank: i + 1,
        score: 1 / (61 + i),
        lexical: { rank: i + 1, matchedBy: 'full_text' },
      })),
    },
    lexical: { ranking: 'kf.lexical', total: hits.length, complete: true, hits },
    withheld: [],
    withheldCount: 0,
  };
}

test(
  'Qualification packs: listed, reviewed, approved by another person and assigned, in words',
  { timeout: 900_000 },
  async () => {
    let approved = false;
    let refuseNext = false;
    const writes = [];
    const h = await startWeb({
      api: async (request, url, body) => {
        if (url.pathname === '/api/readiness') {
          const checks = [{ id: 'database', scope: 'service', status: 'ok', detail: 'ok' }];
          return {
            body: {
              ready: true,
              checks,
              service: { ready: true, checks },
              institutional: { ready: true, checks: [] },
            },
          };
        }
        // Sign-in confirms the one live assignment by reading the documents (lib/session.ts).
        if (url.pathname === '/api/documents') return { body: { documents: [] } };
        if (request.method === 'POST' && url.pathname.startsWith('/api/actions/')) {
          const parsed = JSON.parse(body);
          writes.push({ path: url.pathname, body: parsed });
          if (refuseNext) {
            refuseNext = false;
            return {
              status: 403,
              body: {
                // What the dispatcher's declared map answers, act name and all: the page must
                // not repeat it.
                error: 'separation_of_duty',
                message:
                  'approve_qualification_pack may not be performed by the actor who created the record',
              },
            };
          }
          if (url.pathname === '/api/actions/approve_qualification_pack') approved = true;
          return {
            status: 201,
            body: { actionId: 'act', replayed: false, objectIds: [], auditDigest: 'd'.repeat(64) },
          };
        }
        if (url.pathname === '/api/qualification/packs') {
          const summary = (packId, isApproved) => {
            const r = review(packId, isApproved);
            const latest = r.revisions[0];
            return {
              packId,
              key: r.key,
              title: r.title,
              state: r.state,
              revision: 1,
              requirements: r.requirements.length,
              ownerRole: latest.ownerRole,
              closing: latest.closing,
              acceptorRole: latest.acceptorRole,
              draftedBy: latest.draftedBy,
              draftedAt: latest.draftedAt,
              draftedByReader: latest.draftedByReader,
              approvedBy: latest.approvedBy,
              approvedAt: latest.approvedAt,
            };
          };
          return {
            body: {
              format: 'kf-qualification-pack-list-v1',
              draft: { available: true },
              packs: [summary(MINE, false), summary(THEIRS, approved)],
            },
          };
        }
        if (url.pathname === `/api/qualification/packs/${THEIRS}`) {
          return { body: review(THEIRS, approved) };
        }
        if (url.pathname === `/api/qualification/packs/${MINE}`) {
          return { body: review(MINE, false) };
        }
        if (url.pathname === '/api/search') {
          assert.deepEqual(url.searchParams.getAll('objectType'), ['person']);
          return { body: peopleSearch(url.searchParams.get('q') ?? '') };
        }
        return undefined;
      },
    });
    try {
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1280, height: 900 },
      ]) {
        const at = `${viewport.width} px`;
        approved = false;
        const page = await h.page(viewport);

        // The list: each pack by title and standing, in the navigation.
        await page.goto(`${h.webOrigin}/qualification/packs`);
        await page.getByRole('heading', { name: 'Qualification packs' }).waitFor();
        assert.ok(
          (await navigationPaths(page)).includes('/qualification/packs'),
          'Qualification packs is in the navigation',
        );
        const items = await page
          .locator('[data-pack-item]')
          .evaluateAll((nodes) => nodes.map((n) => n.innerText));
        assert.equal(items.length, 2);
        assert.match(items[0], /Goods-in inspection/);
        assert.match(items[0], /Draft, awaiting approval/);
        assert.match(items[0], /Drafted by you/);
        assert.match(items[1], /AV-3000 programme: your first weeks/);
        assert.match(items[1], /Maintained by Quality director\./);
        assert.match(items[1], /Drafted by Karim Hadj-Ali/);
        assert.match(items[1], /Not yet approved\./);
        assert.equal(
          await page.getByRole('link', { name: 'Draft a pack' }).getAttribute('href'),
          '/qualification/packs/new',
        );
        assert.deepEqual(await houseRuleProblems(page), [], `/qualification/packs at ${at}`);

        // The reader's own draft: nothing offered, and the page says who approves it.
        await page.getByRole('link', { name: 'Goods-in inspection' }).click();
        await page.waitForURL(`${h.webOrigin}/qualification/packs/${MINE}`);
        const mine = page.locator('[data-approval]');
        await mine.waitFor();
        assert.equal(await mine.getByRole('button').count(), 0, 'the drafter is offered nothing');
        assert.match(await mine.innerText(), /You drafted this revision, so you do not approve it/);
        assert.equal(await page.locator('[data-assign]').count(), 0);
        assert.deepEqual(await houseRuleProblems(page), [], `a pack the reader drafted at ${at}`);

        // Another person's draft: what it requires, in words, and Approve.
        await page.goto(`${h.webOrigin}/qualification/packs/${THEIRS}`);
        const requirements = page.locator('[data-requirement-item]');
        await requirements.first().waitFor();
        assert.equal(await requirements.count(), 2);
        const first = await requirements.nth(0).innerText();
        assert.match(first, /Acknowledge: received and reviewed/);
        assert.match(first, /the person themself, by acknowledging it/);
        assert.match(first, /Spécification SP-AV3000 Rev F/);
        assert.match(first, /revision 4, the rule to follow/);
        const second = await requirements.nth(1).innerText();
        assert.match(second, /their contact/);
        assert.match(second, /AeroValve AV-3000/);
        assert.match(second, /Contain nonconformity/);
        assert.match(
          second,
          /Has read specification SP-AV3000 Rev F/,
          'what comes first, by outcome',
        );
        assert.match(await page.locator('[data-revision="1"]').innerText(), /Not approved\./);
        assert.deepEqual(await houseRuleProblems(page), [], `a draft to approve at ${at}`);

        // A refusal comes back in words, without its rule code.
        refuseNext = true;
        await page.getByRole('button', { name: 'Approve this pack' }).click();
        await page.locator('[data-outcome="refused"]').waitFor();
        const refused = await page.locator('[data-outcome="refused"]').innerText();
        assert.match(refused, /^Not approved\. You drafted this pack, so you do not approve it/);
        assert.doesNotMatch(refused, /approve_qualification_pack|KF-QUAL/);
        assert.deepEqual(await houseRuleProblems(page), [], `a refused approval at ${at}`);

        const before = writes.length;
        await page.getByRole('button', { name: 'Approve this pack' }).click();
        await page.locator('[data-outcome="done"]').waitFor();
        const approve = writes.slice(before);
        assert.equal(approve.length, 1, 'one gesture, one act');
        assert.equal(approve[0].path, '/api/actions/approve_qualification_pack');
        assert.deepEqual(approve[0].body.targetIds, [THEIRS]);
        assert.match(approve[0].body.idempotencyKey, /^web-approve-pack-/);
        assert.match(
          await page.locator('[data-approved]').innerText(),
          /Approved by Farida Benziane/,
        );
        assert.deepEqual(await houseRuleProblems(page), [], `an approved pack at ${at}`);

        // Assign it: the person and their contact found by name and picked.
        const assign = page.locator('[data-assign]');
        await assign.waitFor();
        await assign.getByLabel('Find the person').fill('Pauline');
        await assign
          .locator('[data-assign-person]')
          .getByRole('button', { name: 'Search' })
          .click();
        await assign.getByRole('button', { name: 'Choose: Pauline Besson' }).click();
        await assign.getByLabel('Find their contact').fill('Audrey');
        await assign
          .locator('[data-assign-contact]')
          .getByRole('button', { name: 'Search' })
          .click();
        await assign.getByRole('button', { name: 'Choose: Audrey Lescure' }).click();
        assert.match(await assign.innerText(), /Who qualifies: Pauline Besson/);
        assert.match(await assign.innerText(), /Audrey Lescure/);
        assert.deepEqual(await houseRuleProblems(page), [], `assigning at ${at}`);
        const beforeAssign = writes.length;
        await assign.getByRole('button', { name: 'Assign this pack' }).click();
        // Not `hasText: 'Assigned'`: that is a case-blind substring, and the approval's own notice
        // ("People can now be assigned this pack") already holds it.
        await page.locator('[data-outcome="done"]', { hasText: /^Assigned\./ }).waitFor();
        const sent = writes.slice(beforeAssign);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].path, '/api/actions/assign_qualification');
        assert.deepEqual(sent[0].body.payload, {
          pack_id: THEIRS,
          person_id: PAULINE,
          contact_person_id: AUDREY,
        });
        assert.match(sent[0].body.idempotencyKey, /^web-assign-pack-/);
        await page.context().close();
      }
    } finally {
      await h.close();
    }
  },
);
