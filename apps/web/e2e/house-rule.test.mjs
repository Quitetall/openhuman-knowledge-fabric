// The house-rule check itself, in a real browser (house-rule.mjs): every offence it names fires on
// a page that plants it, none fires on text a person must ask for, and a clean page passes. A
// check that cannot fail proves nothing, so this is what the live walk's verdict rests on.
//
// No build and no server: each case is a page set with `setContent`. Run with the other browser
// tests: `pnpm --filter @kf/web test:browser`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { houseRuleProblems, navigationPaths, offencesIn } from './house-rule.mjs';
import { RECEIPT_TITLE_RELEASE } from './host/rules.mjs';

const CLEAN = `<!doctype html><html><head><title>Service status | Knowledge Fabric</title></head>
<body><nav aria-label="Primary"><a href="/">Home</a><a href="/search">Search</a>
<details><summary>More</summary><a href="/status">Service status</a><a href="/">Home</a></details></nav>
<main><h1>Service status</h1><p>Last backup finished 37 minutes ago, on 24 Dec 2026, 06:08.</p>
<p>Véracier AV-3000 programme, revision 3, part VP-200. Controlled Document.</p>
<label>Kind <select><option>Any kind</option><option>Controlled Document</option></select></label>
<label><input type="radio" name="pick" value="01900000-0000-7000-8000-0000000000f4"> Bench rail containment</label>
<p>Certificate NADCAP — UK · uk_01/nadcap_certificate_ndt_bristol_2024.pdf, filed.</p>
<label><input type="checkbox" name="agree" value="role_ack"> I have read it</label>
<details><summary>Technical details</summary><code>01900000-0000-7000-8000-0000000000f1</code>
<code>${'ab12'.repeat(16)}</code> controlled_document {"error": "x"} TypeError: boom</details>
<p hidden>01900000-0000-7000-8000-0000000000f2</p>
<p style="display:none">record_kind</p>
</main></body></html>`;

const PLANTED = [
  ['a raw id', '<p>Record 01900000-0000-7000-8000-0000000000F1</p>'],
  ['a digest', `<p>Digest ${'0a1b2c3d4e5f'}.</p>`],
  ['a digest', '<p>Submitted: 0193a1b2 — a reviewer credits it.</p>'],
  ['a code', '<p>Blocked: role:technical_authority</p>'],
  ['a code', '<select><option>controlled_document</option></select>'],
  ['a code', '<input name="kind" value="controlled_document">'],
  ['an error', '<p>Error: connect ECONNREFUSED 127.0.0.1:4100</p>'],
  ['an error', '<p>at readRecord (/app/lib/record-read.ts:12:7)</p>'],
  ['a data dump', '<pre>{"format": "kf-qualification-pack-v1", "key": "x"}</pre>'],
  ['a data dump', '<pre>[ "a" : 1 ]</pre>'],
];

async function browser() {
  const playwright = await import(process.env.KF_PLAYWRIGHT_CORE_PATH ?? 'playwright-core');
  const launch = { headless: true };
  if (process.env.KF_BROWSER_EXECUTABLE) launch.executablePath = process.env.KF_BROWSER_EXECUTABLE;
  if (process.env.KF_BROWSER_CHANNEL) launch.channel = process.env.KF_BROWSER_CHANNEL;
  return playwright.chromium.launch(launch);
}

test('the house rule fires on every planted offence and on nothing a person must ask for', async () => {
  const instance = await browser();
  try {
    const page = await instance.newPage({ viewport: { width: 390, height: 844 } });

    // Clean: identifiers, a digest, a code, JSON and an error under a closed disclosure, hidden
    // or not displayed are not shown, so none is an offence.
    await page.setContent(CLEAN);
    assert.deepEqual(await houseRuleProblems(page), []);
    assert.deepEqual(await navigationPaths(page), ['/', '/search', '/status']);

    // Opened, the disclosure shows them, and every one is named.
    await page.locator('details', { hasText: 'Technical details' }).locator('summary').click();
    const opened = (await houseRuleProblems(page)).join('\n');
    for (const name of ['a raw id', 'a digest', 'a code', 'a data dump', 'an error']) {
      assert.match(opened, new RegExp(`shows ${name}:`), `${name} once the disclosure is open`);
    }

    // Each planted offence alone, in an otherwise clean page.
    for (const [name, html] of PLANTED) {
      await page.setContent(CLEAN.replace('<h1>Service status</h1>', `<h1>Status</h1>${html}`));
      const problems = await houseRuleProblems(page);
      assert.ok(
        problems.some((p) => p.startsWith(`shows ${name}:`)),
        `${name} planted as ${html} was not reported: ${JSON.stringify(problems)}`,
      );
    }

    // In the page's title, which an installed app shows as its window's name.
    await page.setContent(
      CLEAN.replace('Service status | Knowledge Fabric', '01900000-0000-7000-8000-0000000000f3'),
    );
    assert.ok((await houseRuleProblems(page)).some((p) => p.startsWith('shows a raw id:')));

    // Words a caller put on the host as content are its own: a title naming a build id is not the
    // application showing a digest. Only those words are set aside; the same page's other
    // offences are still reported.
    const titled = CLEAN.replace(
      '<h1>Service status</h1>',
      '<h1>Status</h1><p>Receipt knowledge-fabric-ba7ce745c8f3: the private-host runbook</p>',
    );
    await page.setContent(titled);
    assert.ok((await houseRuleProblems(page)).some((p) => p.startsWith('shows a digest:')));
    const release = { ownText: ['knowledge-fabric-ba7ce745c8f3'] };
    assert.deepEqual(await houseRuleProblems(page, release), []);
    await page.setContent(titled.replace('</p>', ' 5f8b6c7e9a</p>'));
    assert.ok(
      (await houseRuleProblems(page, release)).some((p) => p.startsWith('shows a digest:')),
    );

    // A pattern sets aside every title the receipts runner wrote, from any run and as a page
    // shows a file's title (hyphens as spaces): kf-vps-1's home page, 2026-12-25.
    const runnerTitles = CLEAN.replace(
      '<h1>Service status</h1>',
      '<h1>Status</h1><p>Photo: Receipt knowledge fabric a172b8c35ccf: layers diagram</p>' +
        '<p>Verified Receipt knowledge-fabric-ba7ce745c8f3: a phone capture</p>',
    );
    await page.setContent(runnerTitles);
    assert.equal(
      (await houseRuleProblems(page)).filter((p) => p.startsWith('shows a digest:')).length,
      2,
    );
    const titles = { ownText: [RECEIPT_TITLE_RELEASE] };
    assert.deepEqual(await houseRuleProblems(page, titles), []);
    await page.setContent(runnerTitles.replace('a phone capture', 'a phone capture 5f8b6c7e9a'));
    assert.ok((await houseRuleProblems(page, titles)).some((p) => p.startsWith('shows a digest:')));

    // A stub with no main, and a page wider than the phone.
    await page.setContent('<!doctype html><title>x</title><p>Coming soon.</p>');
    assert.ok((await houseRuleProblems(page)).includes('no main content (a stub)'));
    await page.setContent(CLEAN.replace('<main>', '<main><div style="width:900px">wide</div>'));
    assert.ok((await houseRuleProblems(page)).some((p) => p.startsWith('scrolls sideways')));
  } finally {
    await instance.close();
  }
});

test('offencesIn reads text, not markup, and quotes where it found each', () => {
  assert.deepEqual(offencesIn('Plan approved on 24 Dec 2026 by Audrey Lescure.'), []);
  assert.deepEqual(offencesIn('Revision 2 of VP-200, kept off-site.'), []);
  const [only] = offencesIn('Kind: controlled_document, state effective');
  assert.equal(only?.name, 'a code');
  assert.match(only?.excerpt ?? '', /controlled_document/);
  // A file's name is the person's own, not a code; a code beside it still is.
  const named = offencesIn(
    'Report — UK · qualite/rnc/rnc_2024_001.pdf. Kind: controlled_document.',
  );
  assert.deepEqual(
    named.map((o) => o.name),
    ['a code'],
  );
  assert.match(named[0]?.excerpt ?? '', /controlled_document/);
});

test('a table scrolls inside its box at 390 px, its visually hidden header included', async () => {
  // The web application's own stylesheet and /assistants' connections table: before the box was
  // a positioned ancestor, the absolutely positioned "Revoke" header (.kf-sr-only) sat at the
  // table's right edge and widened the page to 594 px (kf-vps-1 receipts, 2026-12-25).
  const css = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');
  const head = ['Name', 'Made', 'Last used', 'Expires', 'State'].map((h) => `<th>${h}</th>`);
  const row = ['Claude on my laptop', '25 Dec 2026, 02:31', 'Never', '1 Jan 2027', 'Active'];
  const instance = await browser();
  try {
    const page = await instance.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(
      `<!doctype html><html><head><title>Assistants | Knowledge Fabric</title><style>${css}</style>` +
        `</head><body><main class="kf-page kf-page-narrow"><h1>Connect an assistant</h1>` +
        `<div class="kf-table-scroll"><table class="kf-table"><thead><tr>${head.join('')}` +
        `<th><span class="kf-sr-only">Revoke</span></th></tr></thead><tbody><tr>` +
        `${row.map((c) => `<td>${c}</td>`).join('')}<td><button>Revoke</button></td>` +
        `</tr></tbody></table></div></main></body></html>`,
    );
    assert.deepEqual(await houseRuleProblems(page), []);
    // The table itself is wider than the phone, and scrolls in its box.
    const box = await page
      .locator('.kf-table-scroll')
      .evaluate((e) => [e.scrollWidth, e.clientWidth]);
    assert.ok(box[0] > box[1], `the table scrolls in its box (${box.join(' > ')})`);
  } finally {
    await instance.close();
  }
});
