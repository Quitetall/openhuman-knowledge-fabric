// People and roles in a real browser against a production build (harness.mjs): the reader's role
// by name with what it grants in words, every role in the organization, and the invitations the
// reader may follow, each held to the house rule (house-rule.mjs) at 390 px and desktop width.
//
// Read only: nothing on these pages writes. Inviting and granting stay owner-credential acts
// (KF-SAS-RQ-236); the owner's command is shown on request, never run from here.
//
// Run with the other browser tests: `pnpm --filter @kf/web test:browser`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { ORGANIZATION_ID, startWeb } from './harness.mjs';
import { houseRuleProblems, navigationPaths } from './house-rule.mjs';

const PROGRAMME = '01900000-0000-7000-8000-0000000000b1';
const HIDDEN = '01900000-0000-7000-8000-0000000000b2';
const NOW = Date.now();
const day = 86400_000;

const template = (capability, scopeObjectId, scopeTitle, ceiling, reason) => ({
  id: `${capability}-${scopeObjectId}`,
  capability,
  scopeObjectId,
  organizationWide: scopeObjectId === ORGANIZATION_ID,
  classificationCeiling: ceiling,
  reason,
  definedAt: '2026-10-07T00:00:00.000Z',
  scopeTitle,
});

const ROLES = {
  format: 'kf-role-presets-v1',
  organizationId: ORGANIZATION_ID,
  roles: [
    {
      roleId: 'staff',
      description: 'Every person of the organization: reads the living organization overview.',
      templates: [template('read', HIDDEN, null, 'internal', 'Everyone reads the overview')],
      includes: [],
    },
    {
      roleId: 'technical_authority',
      description: 'Technical direction, decision disposition and acceptance.',
      templates: [
        template('read', ORGANIZATION_ID, null, 'confidential', 'The authority matrix'),
        template('act', PROGRAMME, 'AV-3000 programme', null, 'Accepts the programme’s work'),
      ],
      includes: [{ inclusionId: 'i1', roleId: 'staff' }],
    },
    {
      // A team granted its documents one by one, as a need-to-know matrix grants them, with the
      // reasons such a load records: the page counts them and lists them only on request.
      roleId: 'av3000_programme',
      description: 'The AV-3000 servo-valve programme team.',
      templates: [1, 2, 3, 4, 5].map((n) =>
        template(
          'read',
          `01900000-0000-7000-8000-0000000000c${String(n)}`,
          `Test report ${String(n)} — Aero · essais/rapport_essai_${String(n)}.pdf`,
          null,
          `Need-to-know matrix VER-GOV-RIM-001: av3000_programme reads pdf:DOC-927dec0${String(n)}`,
        ),
      ),
      includes: [],
    },
  ],
};

const INVITATIONS = {
  format: 'kf-invitation-list-v1',
  invitations: [
    {
      invitationId: '01900000-0000-7000-8000-0000000000b3',
      personName: 'Lucie Garnier',
      roleId: 'performer',
      contactName: 'Audrey Lescure',
      invitedAt: new Date(NOW - 2 * day).toISOString(),
      expiresAt: new Date(NOW + 5 * day).toISOString(),
      expired: false,
      recordState: 'assigned',
      sentByReader: true,
      forReader: false,
    },
    {
      invitationId: '01900000-0000-7000-8000-0000000000b4',
      personName: 'Mathieu Roux',
      roleId: 'engineer',
      contactName: null,
      invitedAt: new Date(NOW - 40 * day).toISOString(),
      expiresAt: new Date(NOW - 33 * day).toISOString(),
      expired: true,
      recordState: 'qualified',
      sentByReader: true,
      forReader: false,
    },
  ],
};

test(
  'People and Roles say who you are here and who is joining, in words',
  { timeout: 900_000 },
  async () => {
    let invitations = INVITATIONS;
    const h = await startWeb({
      api: async (_request, url) => {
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
        if (url.pathname === '/api/roles') return { body: ROLES };
        if (url.pathname === '/api/invitations') return { body: invitations };
        return undefined;
      },
    });
    try {
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 1280, height: 900 },
      ]) {
        const at = `${viewport.width} px`;
        const page = await h.page(viewport);
        await page.goto(`${h.webOrigin}/people`);
        assert.ok((await navigationPaths(page)).includes('/people'), 'People is in the navigation');
        const mine = page.locator('[data-my-role]');
        assert.equal(await mine.count(), 1);
        const role = await mine.innerText();
        assert.match(role, /^Technical authority/);
        assert.match(role, /working in it now/);
        assert.match(role, /Reads everything in the organization, up to Confidential\./);
        assert.match(role, /Can act on AV-3000 programme, up to the person’s own clearance\./);
        assert.match(role, /Includes Staff, and so everything it grants\./);
        const listed = await page
          .locator('[data-invitation]')
          .evaluateAll((nodes) => nodes.map((n) => [n.dataset.verdict, n.innerText]));
        assert.deepEqual(
          listed.map(([verdict]) => verdict),
          ['waiting', 'good'],
        );
        assert.match(listed[0][1], /Lucie Garnier, as Performer/);
        assert.match(listed[0][1], /working through Start Here/);
        assert.match(listed[0][1], /by you/);
        assert.match(listed[0][1], /contact: Audrey Lescure/);
        assert.match(listed[1][1], /Joined and qualified/);
        // The owner's command, with this organization filled in, only on request.
        const command = page.locator('[data-invite-command]');
        assert.equal(await command.getAttribute('open'), null);
        assert.deepEqual(await houseRuleProblems(page), [], `/people at ${at}`);
        await command.locator('summary').click();
        assert.match(await command.innerText(), new RegExp(`--organization ${ORGANIZATION_ID}`));
        assert.match(await command.innerText(), /pnpm kf invite/);
        const width = await page.evaluate(() => ({
          scroll: globalThis.document.scrollingElement.scrollWidth,
          client: globalThis.document.scrollingElement.clientWidth,
        }));
        assert.ok(width.scroll <= width.client, `the command fits at ${at}`);

        await page.getByRole('link', { name: 'Every role in this organization' }).click();
        await page.waitForURL(`${h.webOrigin}/people/roles`);
        const roles = await page
          .locator('[data-role-preset]')
          .evaluateAll((nodes) => nodes.map((n) => n.innerText));
        assert.equal(roles.length, 3);
        assert.match(roles[0], /^Staff/);
        assert.match(roles[0], /Reads a record you cannot see, up to Company\./);
        assert.doesNotMatch(roles[1], /Accepts the programme’s work/, 'why, only on request');
        assert.match(roles[2], /^Av3000 programme/);
        assert.match(roles[2], /Reads 5 records, up to the person’s own clearance\./);
        const team = page.locator('[data-role-preset]').nth(2);
        const which = team.locator('details', { hasText: 'Which records' });
        const why = team.locator('[data-grant-reasons]');
        for (const asked of [which, why]) {
          assert.equal(await asked.getAttribute('open'), null, 'waits to be asked for');
        }
        assert.deepEqual(await houseRuleProblems(page), [], `/people/roles at ${at}`);
        await which.locator('summary').click();
        assert.equal(await which.locator('li').count(), 5);
        assert.match(await which.innerText(), /Test report 1 — Aero/);
        await why.locator('summary').click();
        assert.match(await why.innerText(), /Need-to-know matrix VER-GOV-RIM-001/);
        const reasons = page.locator('[data-role-preset]').nth(1).locator('[data-grant-reasons]');
        await reasons.locator('summary').click();
        assert.match(
          await reasons.innerText(),
          /Can act on AV-3000 programme.*Accepts the programme’s work/s,
        );

        // None to show is said, not an empty box.
        invitations = { format: 'kf-invitation-list-v1', invitations: [] };
        await page.goto(`${h.webOrigin}/people`);
        await page.locator('[data-invitations="none"]').waitFor();
        assert.deepEqual(await houseRuleProblems(page), [], `/people, none, at ${at}`);
        invitations = INVITATIONS;
        await page.context().close();
      }
    } catch (error) {
      error.message = `${error.message}\n--- next logs ---\n${h.logs().slice(-3000)}`;
      throw error;
    } finally {
      await h.close();
    }
  },
);
