/**
 * The multi-organization fixture (fixtures/multi), walked through a real browser: for one
 * person of every organization, Keycloak's own login form, the context chosen the way the web
 * application offers it, and then the tenant boundary as the page shows it.
 *
 *   - the person finds their own organization's words (the probe can fail)
 *   - every other organization's words find nothing, and the page states no withheld count
 *   - another organization's object id opens exactly as an id that exists nowhere: "Record
 *     not found", with nothing of the record on the page
 *
 * The web application's picker lists every organization the signed-in person holds a live
 * assignment in, under its legal name (GET /session/contexts, 20260926120000); KF_WEB_ORGANIZATION
 * (the multi stack names Redwood Inference) only puts that one first. A person with more than one
 * assignment picks their context from the list, never typing an id; a person with exactly one is
 * given it without the picker (lib/auth/auto-context.ts). Either way the context held is checked,
 * and no page they see names another organization: not its id, not its legal name.
 *
 * Opt-in only (`KF_MULTI_LIVE=1`): it needs the multi stack running with every corpus's --sample
 * loaded and the persona passwords on this machine. Passwords are typed into Keycloak's form and
 * never logged or put in an assertion message.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LIVE = process.env.KF_MULTI_LIVE === '1';
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');
const STEP_TIMEOUT = 45_000;

/** The words the header's Details give a ceiling (apps/web/src/lib/auth/identity-label.ts). */
const CEILING_WORDS = {
  public: 'Anyone, including outside the company',
  internal: 'Everyone in the company',
  confidential: 'Confidential: a smaller group',
  restricted: 'Restricted: the fewest people',
};

/** No other organization's id or legal name anywhere on the page `p` shows now. */
async function nothingOfStrangers(p, where, strangers) {
  const page = await p.locator('main').innerText();
  const html = await p.content();
  for (const other of strangers) {
    assert.ok(!html.includes(other.organizationId), `no ${other.legalName} id on ${where}`);
    assert.ok(!page.includes(other.legalName), `no ${other.legalName} name on ${where}`);
  }
}

/**
 * Signs `person` in through Keycloak's form, on the way to /search, and returns the page once a
 * context is held. Who sees the picker is the web's rule (lib/auth/auto-context.ts): a person
 * with exactly one live assignment in one organization is given it at their full clearance and
 * lands where they were going; anyone else chooses on /session/select. Either way the context
 * held afterwards must be the person's own assignment in their own organization, at their
 * clearance, and the page must name no other organization.
 */
async function signIn(browser, web, person, context, strangers) {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(STEP_TIMEOUT);
  ctx.setDefaultNavigationTimeout(STEP_TIMEOUT);
  const p = await ctx.newPage();
  await p.goto(`${web}/search`);
  if (!p.url().startsWith(web)) {
    await p.locator('#username').fill(person.username);
    await p.locator('#password').fill(person.password);
    await p.locator('#kc-login').click();
  }
  await p.waitForURL((url) => url.href.startsWith(web) && !url.pathname.startsWith('/auth/'));
  const landed = new URL(p.url()).pathname;
  if (landed === '/session/select') {
    const listed = p.locator('[data-organization-list]');
    const failure = p.locator('[data-assignments]');
    await Promise.race([listed.waitFor(), failure.waitFor()]);
    assert.equal(
      await failure.count(),
      0,
      `the picker lists ${person.username}'s assignments` +
        ((await failure.count()) > 0 ? `: ${await failure.first().innerText()}` : ''),
    );
    // The person's own organization, under its legal name, with their assignment in it.
    const own = p.locator(`section[data-organization="${context.organizationId}"]`);
    assert.equal(await own.count(), 1, `${context.legalName} is listed for ${person.username}`);
    assert.equal((await own.locator('h2').innerText()).trim(), context.legalName);
    await nothingOfStrangers(p, 'the picker', strangers);
    const radio = own.locator(`input[type="radio"][value="${context.assignmentId}"]`);
    assert.equal(await radio.count(), 1, `${person.username}'s assignment is offered`);
    await radio.check();
    await own.locator('select[name="maxClassification"]').selectOption(person.clearance);
    await own.getByRole('button', { name: 'Continue', exact: true }).click();
    await p.waitForURL(`${web}/search**`);
  } else {
    assert.equal(landed, '/search', `${person.username} lands where they were going`);
  }
  // The context now held, as the header's Details state it. Details is folded, so its text is
  // read as textContent: innerText of a closed <details> is empty in Chromium.
  const details = p.locator('.kf-identity-details');
  await details.waitFor({ state: 'attached' });
  const ids = (await details.locator('code').allTextContents()).map((id) => id.trim());
  assert.ok(
    ids.includes(context.organizationId),
    `${person.username} acts in ${context.legalName}`,
  );
  assert.ok(ids.includes(context.assignmentId), `${person.username} acts in their own assignment`);
  assert.equal(
    (await details.locator('.kf-identity-note strong').textContent())?.trim(),
    CEILING_WORDS[person.clearance] ?? person.clearance,
    `${person.username} reads at their clearance`,
  );
  await nothingOfStrangers(p, `${person.username}'s first page`, strangers);
  return { ctx, page: p };
}

async function searchCounts(page, web, query) {
  await page.goto(`${web}/search?q=${encodeURIComponent(query)}`);
  // The complete list of word matches is folded under the fused list: present, not shown.
  const lexical = page.locator('section[data-list="lexical"]');
  await lexical.waitFor({ state: 'attached' });
  const total = Number(await lexical.getAttribute('data-total'));
  assert.ok(Number.isSafeInteger(total), 'the lexical list states its total');
  const withheld = page.locator('[data-withheld-count]');
  return {
    total,
    withheld:
      (await withheld.count()) === 0
        ? 0
        : Number(await withheld.first().getAttribute('data-withheld-count')),
    // Every record the page names, in any list, shown or folded.
    ids: await page
      .locator('article[data-object-id]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-object-id'))),
  };
}

/** What the object page shows, without the id itself (which the page may echo). */
async function objectPage(page, web, id) {
  await page.goto(`${web}/objects/${encodeURIComponent(id)}`);
  const heading = page.locator('main h1').first();
  await heading.waitFor();
  const text = (await page.locator('main').innerText()).replaceAll(id, '<id>');
  return { heading: await heading.innerText(), text };
}

test(
  'multi-organization: each person finds their own, and nothing of any other organization',
  {
    skip: LIVE
      ? false
      : 'live stack walk; set KF_MULTI_LIVE=1 with the multi stack (fixtures/multi) running and the samples loaded',
    timeout: 900_000,
  },
  async () => {
    const { stackSettings } = await import(path.join(FIXTURES, 'lib', 'stack.mjs'));
    const { readPasswords } = await import(path.join(FIXTURES, 'lib', 'loader.mjs'));
    const { personasFile } = await import(path.join(FIXTURES, 'lib', 'stack.mjs'));
    const { organizations, probeTable } = await import(
      path.join(FIXTURES, 'multi', 'organizations.mjs')
    );
    const settings = stackSettings();
    const web = (process.env.KF_MULTI_WEB ?? settings.web).replace(/\/$/, '');
    const orgs = await organizations(settings);
    const probes = await probeTable(orgs, { settings });
    assert.ok(orgs.length >= 5, `the multi stack holds every sample (found ${orgs.length})`);
    const walk = [];
    for (const org of orgs) {
      const ids = JSON.parse(
        await readFile(path.join(settings.state, `${org.id}-ids.json`), 'utf8'),
      );
      const passwords = await readPasswords(personasFile(org.personasCorpus));
      const person = org.people.find((p) => p.key === org.strong);
      const password = passwords.get(person.username);
      assert.ok(password !== undefined, `a password for ${org.id}'s persona`);
      const artifact = Object.values(ids.documents).find((d) => d.artifactId)?.artifactId;
      walk.push({
        org,
        ids,
        person: { ...person, password },
        artifact,
        probes: probes.get(org.id),
      });
    }

    const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
    const launchOptions = { headless: true };
    if (process.env.KF_BROWSER_EXECUTABLE)
      launchOptions.executablePath = process.env.KF_BROWSER_EXECUTABLE;
    const browser = await playwright.chromium.launch(launchOptions);
    try {
      for (const [index, a] of walk.entries()) {
        const b = walk[(index + 1) % walk.length];
        const { ctx, page } = await signIn(
          browser,
          web,
          a.person,
          {
            organizationId: a.ids.organizationId,
            legalName: a.org.legalName,
            assignmentId: a.ids.people[a.person.key].assignmentId,
          },
          walk
            .filter((other) => other !== a)
            .map((other) => ({
              organizationId: other.ids.organizationId,
              legalName: other.org.legalName,
            })),
        );
        const own = await searchCounts(page, web, a.probes[0]);
        assert.ok(own.total > 0, `${a.org.id} finds its own "${a.probes[0]}" on the page`);
        for (const other of walk) {
          if (other === a) continue;
          const counts = await searchCounts(page, web, other.probes.join(' or '));
          // The probe words occur in no other organization's SAMPLE; a stack holding a full
          // corpus may hold them in A's own records, which A then finds. Nothing of B may appear,
          // and with nothing found, nothing may be counted as withheld.
          const theirs = new Set(
            Object.values(other.ids.documents ?? {}).flatMap((d) =>
              [d.artifactId, d.textArtifactId].filter(Boolean),
            ),
          );
          assert.ok(theirs.size > 0, `${other.org.id}'s artifacts are known to the probe`);
          assert.deepEqual(
            counts.ids.filter((id) => theirs.has(id)),
            [],
            `${a.org.id} is shown nothing of ${other.org.id}`,
          );
          if (counts.total === 0) {
            assert.equal(
              counts.withheld,
              0,
              `${a.org.id} sees nothing of ${other.org.id}, and is told of nothing withheld`,
            );
          }
        }
        const foreign = await objectPage(page, web, b.artifact);
        const nowhere = await objectPage(page, web, '01a0d6d3-0000-7000-8000-00000000abcd');
        // A record page's one answer for an id that is unknown or not the reader's
        // (components/record-not-found.tsx); the deepEqual below is the boundary itself.
        assert.equal(
          foreign.heading,
          'Record not found',
          `${a.org.id} opening ${b.org.id}'s artifact`,
        );
        assert.deepEqual(
          foreign,
          nowhere,
          `${b.org.id}'s artifact reads as an id that exists nowhere`,
        );
        for (const d of b.org.documents.slice(0, 20)) {
          if (d.title !== '') assert.ok(!foreign.text.includes(d.title), `no ${b.org.id} title`);
        }
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
  },
);
