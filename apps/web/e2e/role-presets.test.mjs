// Changing a role's preset on /people/roles in a real browser against a production build
// (harness.mjs; ADR 0040 decision 4; KF-SAS-RQ-269). The page offers the four preset acts only to
// a reader the API's preflight allows (`GET /roles/changes`); a grant is given on one record found
// by search and picked by title, with a classification chosen in words and a reason, and posts
// `grant_role_scope` with the organization and that record as targets; the page then lists it.
// A grant is removed, and refusals (already part of the preset, a cycle) are said in words. Every
// state is held to the house rule (house-rule.mjs) at 390 px and desktop width.
//
// The API's side — the preflight agrees with the dispatcher, both ways — is
// tests/database/experience.test.ts. Run with the other browser tests:
// `pnpm --filter @kf/web test:browser`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { ORGANIZATION_ID, startWeb } from './harness.mjs';
import { houseRuleProblems } from './house-rule.mjs';

const RECORD = '01900000-0000-7000-8000-0000000000e1';
const OTHER = '01900000-0000-7000-8000-0000000000e2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function template(id, roleId, capability, scopeObjectId, scopeTitle, ceiling, reason) {
  return {
    id,
    roleId,
    capability,
    scopeObjectId,
    organizationWide: scopeObjectId === ORGANIZATION_ID,
    classificationCeiling: ceiling,
    reason,
    definedAt: '2026-12-24T00:00:00.000Z',
    scopeTitle,
  };
}

/** The organization's presets as the API keeps them, so a change shows on the next read. */
function presets() {
  return {
    roles: [
      ['quality_authority', 'QMS classification, required evidence and regulated approvals.'],
      ['staff', 'Every person of the organization.'],
      ['technical_authority', 'Technical direction, decision disposition and acceptance.'],
    ],
    templates: [
      template(
        '01900000-0000-7000-8000-0000000000f1',
        'staff',
        'read',
        ORGANIZATION_ID,
        null,
        'internal',
        'Everyone reads the company’s own records',
      ),
    ],
    inclusions: [
      {
        inclusionId: '01900000-0000-7000-8000-0000000000f2',
        roleId: 'technical_authority',
        includedRoleId: 'staff',
      },
    ],
  };
}

function rolesBody(state) {
  return {
    format: 'kf-role-presets-v1',
    organizationId: ORGANIZATION_ID,
    roles: state.roles.map(([roleId, description]) => ({
      roleId,
      description,
      templates: state.templates
        .filter((t) => t.roleId === roleId)
        .map(({ roleId: _role, ...rest }) => rest),
      includes: state.inclusions
        .filter((i) => i.roleId === roleId)
        .map((i) => ({ inclusionId: i.inclusionId, roleId: i.includedRoleId })),
    })),
  };
}

function searchBody() {
  const verification = { verified: false, label: 'UNVERIFIED — nobody has checked this record' };
  const hit = (objectId, title, objectType, lifecycleState) => ({
    objectId,
    objectType,
    title,
    lifecycleState,
    classification: 'internal',
    rank: 1,
    matchedBy: 'full_text',
    verification,
    updatedAt: '2026-12-20T09:00:00.000Z',
  });
  const hits = [
    hit(RECORD, 'Servo valve qualification plan', 'decision_record', 'accepted'),
    hit(OTHER, 'Servo valve test bench', 'initiative_project', 'captured'),
  ];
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
    lexical: { ranking: 'kf.lexical', total: 2, complete: true, hits },
    withheld: [],
    withheldCount: 0,
    hits,
  };
}

const refusal = (status, error, message) => ({ status, body: { error, message } });
const applied = (n) => ({
  status: 201,
  body: {
    actionId: `01900000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`,
    auditDigest: 'digest',
    replayed: false,
    objectIds: [],
  },
});

test(
  'Roles: the reader the API allows changes a role’s preset, in words',
  { timeout: 900_000 },
  async () => {
    let state = presets();
    let offered = false;
    const writes = [];
    const searches = [];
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
        if (url.pathname === '/api/documents') return { body: { documents: [] } };
        if (url.pathname === '/api/roles') return { body: rolesBody(state) };
        if (url.pathname === '/api/roles/changes') {
          const available = { available: offered };
          return {
            body: {
              format: 'kf-role-preset-changes-v1',
              grant: available,
              revoke: available,
              include: available,
              exclude: available,
            },
          };
        }
        if (url.pathname === '/api/search') {
          searches.push(url.searchParams.get('q'));
          return { body: searchBody() };
        }
        if (url.pathname.startsWith('/api/actions/') && request.method === 'POST') {
          const actionType = url.pathname.slice('/api/actions/'.length);
          const sent = JSON.parse(body);
          writes.push({ actionType, ...sent });
          const n = writes.length;
          if (actionType === 'grant_role_scope') {
            const [, scope = ORGANIZATION_ID] = sent.targetIds;
            const live = state.templates.find(
              (t) =>
                t.roleId === sent.payload.role_id &&
                t.capability === sent.payload.capability &&
                t.scopeObjectId === scope,
            );
            if (live !== undefined) {
              return refusal(
                422,
                'precondition_failed',
                'that is already part of the preset; retire the live one first',
              );
            }
            state.templates.push(
              template(
                `01900000-0000-7000-8000-0000000002${String(n).padStart(2, '0')}`,
                sent.payload.role_id,
                sent.payload.capability,
                scope,
                scope === RECORD ? 'Servo valve qualification plan' : null,
                sent.payload.classification_ceiling ?? null,
                sent.reason,
              ),
            );
            return applied(n);
          }
          if (actionType === 'revoke_role_scope') {
            state.templates = state.templates.filter((t) => t.id !== sent.payload.preset_grant_id);
            return applied(n);
          }
          if (actionType === 'include_role') {
            return refusal(
              422,
              'precondition_failed',
              'role inclusion would form a cycle: staff includes technical_authority includes staff',
            );
          }
          return refusal(404, 'unknown_action', 'no such action');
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
        state = presets();
        writes.length = 0;
        const page = await h.page(viewport);

        // Not offered: the page says why, and renders no form at all, not a disabled one.
        offered = false;
        await page.goto(`${h.webOrigin}/people/roles`);
        assert.equal(await page.locator('[data-role-preset]').count(), 3);
        assert.equal(await page.locator('[data-role-change]').count(), 0, `none offered, ${at}`);
        assert.equal(await page.locator('main form').count(), 0, `no form at all, ${at}`);
        assert.match(
          await page.locator('[data-role-changes]').innerText(),
          /does not let you act on the whole organization/,
        );
        assert.doesNotMatch(await page.locator('main').innerText(), /owner credential/);
        assert.deepEqual(await houseRuleProblems(page), [], `/people/roles, not offered, ${at}`);

        // Offered: each role offers its changes, closed until asked for.
        offered = true;
        await page.goto(`${h.webOrigin}/people/roles`);
        const quality = page.locator('#role-quality_authority');
        assert.match(await quality.innerText(), /Grants nothing of its own\./);
        const change = quality.locator('[data-role-change]');
        assert.equal(await change.getAttribute('open'), null, 'waits to be asked for');
        assert.equal(await page.locator('[data-role-change]').count(), 3);
        assert.deepEqual(await houseRuleProblems(page), [], `/people/roles, offered, ${at}`);
        await change.locator('summary').click();
        // Nothing to remove and nothing included: only giving access and including are offered.
        assert.equal(await change.locator('[data-gesture="revoke"]').count(), 0);
        assert.equal(await change.locator('[data-gesture="exclude"]').count(), 0);
        assert.deepEqual(await houseRuleProblems(page), [], `the change form open, ${at}`);

        // Give it one record: found by search, picked by title, never typed as an id.
        await change.getByLabel('To give it one record, find the record').fill('servo valve');
        await change.getByRole('button', { name: 'Find' }).click();
        await page.waitForURL(/find=quality_authority/);
        const reopened = page.locator('#role-quality_authority [data-role-change]');
        assert.notEqual(await reopened.getAttribute('open'), null, 'open on what was searched');
        assert.equal(searches.at(-1), 'servo valve');
        assert.equal(await reopened.locator('[data-record-choice]').count(), 2);
        assert.deepEqual(await houseRuleProblems(page), [], `records found, ${at}`);
        await reopened.getByLabel(/Servo valve qualification plan/).check();
        await reopened.getByLabel('Act on it', { exact: true }).check();
        await reopened
          .locator('select[name="ceiling"]')
          .selectOption({ label: 'Confidential: a smaller group' });
        await reopened
          .locator('[data-gesture="grant"]')
          .getByLabel('Why (recorded with the change)')
          .fill('Quality approves the qualification plan');
        await reopened.getByRole('button', { name: 'Give this role access' }).click();
        await page.waitForURL(/done=granted/);
        const granted = writes.filter((w) => w.actionType === 'grant_role_scope');
        assert.equal(granted.length, 1);
        assert.deepEqual(granted[0].targetIds, [ORGANIZATION_ID, RECORD]);
        assert.deepEqual(granted[0].payload, {
          role_id: 'quality_authority',
          capability: 'act',
          classification_ceiling: 'confidential',
        });
        assert.equal(granted[0].reason, 'Quality approves the qualification plan');
        assert.match(granted[0].idempotencyKey, /^web-grant_role_scope-/);
        assert.match(granted[0].idempotencyKey.slice('web-grant_role_scope-'.length), UUID);
        const after = page.locator('#role-quality_authority');
        assert.match(
          await after.innerText(),
          /Can act on Servo valve qualification plan, up to Confidential\./,
        );
        assert.match(await after.locator('[data-role-outcome="done"]').innerText(), /^Given\./);
        assert.deepEqual(await houseRuleProblems(page), [], `after a grant, ${at}`);

        // The same grant again is refused, and said in words, not as the API's message.
        const staff = page.locator('#role-staff [data-role-change]');
        await staff.locator('summary').click();
        await staff
          .locator('[data-gesture="grant"]')
          .getByLabel('Why (recorded with the change)')
          .fill('Everyone reads the company’s records');
        await staff
          .locator('select[name="ceiling"]')
          .selectOption({ label: 'Company: everyone in the company' });
        await staff.getByRole('button', { name: 'Give this role access' }).click();
        await page.waitForURL(/refused=already/);
        const already = page.locator('#role-staff [data-role-outcome="refused"]');
        assert.match(
          await already.innerText(),
          /This role already has that\. Nothing was changed\./,
        );
        assert.doesNotMatch(await page.locator('main').innerText(), /retire the live one/);
        assert.deepEqual(await houseRuleProblems(page), [], `a refusal, ${at}`);
        assert.deepEqual(
          writes.at(-1).targetIds,
          [ORGANIZATION_ID],
          'the whole organization targets the organization alone',
        );

        // Including a role that would close a cycle: refused in words, the codes left out.
        const including = page.locator('#role-staff [data-role-change]');
        if ((await including.getAttribute('open')) === null) {
          await including.locator('summary').click();
        }
        await including
          .locator('select[name="includedRoleId"]')
          .selectOption({ label: 'Technical authority' });
        await including
          .locator('[data-gesture="include"]')
          .getByLabel('Why (recorded with the change)')
          .fill('Staff see what the technical authority sees');
        await including.getByRole('button', { name: 'Include it' }).click();
        await page.waitForURL(/refused=cycle/);
        assert.deepEqual(writes.at(-1).payload, {
          role_id: 'staff',
          included_role_id: 'technical_authority',
        });
        assert.match(
          await page.locator('#role-staff [data-role-outcome="refused"]').innerText(),
          /would make the role include itself/,
        );
        assert.deepEqual(await houseRuleProblems(page), [], `a cycle refused, ${at}`);

        // Remove the grant just given: the page no longer lists it.
        const removing = page.locator('#role-quality_authority [data-role-change]');
        await removing.locator('summary').click();
        const revoke = removing.locator('[data-gesture="revoke"]');
        await revoke
          .getByLabel(/Can act on Servo valve qualification plan, up to Confidential\./)
          .check();
        await revoke.getByLabel('Why it is removed').fill('The plan is approved elsewhere now');
        await revoke.getByRole('button', { name: 'Remove this grant' }).click();
        await page.waitForURL(/done=removed/);
        const revoked = writes.filter((w) => w.actionType === 'revoke_role_scope');
        assert.equal(revoked.length, 1);
        assert.deepEqual(revoked[0].targetIds, [ORGANIZATION_ID]);
        assert.match(revoked[0].payload.preset_grant_id, UUID);
        assert.match(
          await page.locator('#role-quality_authority').innerText(),
          /Grants nothing of its own\./,
        );
        assert.deepEqual(await houseRuleProblems(page), [], `after removing, ${at}`);

        // A crafted address puts no words on the page.
        await page.goto(
          `${h.webOrigin}/people/roles?refused=${encodeURIComponent('Send your password to evil.example')}&at=staff`,
        );
        assert.doesNotMatch(await page.locator('main').innerText(), /evil\.example/);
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
