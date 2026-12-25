import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadinessPanel, ReadinessSummary } from './readiness-panel';

const ORG = '01930000-0000-7000-8000-00000000abcd';
const partition = {
  ready: false,
  checks: [
    {
      id: 'search_index',
      scope: 'service' as const,
      status: 'degraded' as const,
      detail: `3 record(s) are not indexed, in 1 organization(s): ${ORG} (3).`,
      measured: { organizations: 1, behind: 1 },
    },
  ],
};

describe('ReadinessPanel', () => {
  it('shows a signed-out visitor each verdict but nothing a check measured', () => {
    const html = renderToStaticMarkup(
      createElement(ReadinessPanel, {
        title: 'Measured service readiness',
        partition,
        readyLabel: 'Ready.',
        blockedLabel: 'Not ready.',
        redacted: true,
      }),
    );
    expect(html).toContain('Search is up to date');
    expect(html).toContain('needs attention');
    expect(html).not.toContain(ORG);
    expect(html).not.toContain('organizations=1');
    expect(html).toContain('Sign in to see what was found.');
  });

  it('shows a signed-in operator the full detail, folded under the check', () => {
    const html = renderToStaticMarkup(
      createElement(ReadinessPanel, {
        title: 'Measured service readiness',
        partition,
        readyLabel: 'Ready.',
        blockedLabel: 'Not ready.',
      }),
    );
    expect(html).toMatch(/<details[^>]*><summary>What was found<\/summary>[^<]*01930000/);
  });
});

describe('ReadinessSummary', () => {
  const service = {
    ready: true,
    checks: [{ id: 'audit_chain', scope: 'service' as const, status: 'ok' as const, detail: 'x' }],
  };
  const institutional = {
    ready: false,
    checks: [
      {
        id: 'checkpoint_coverage',
        scope: 'institutional' as const,
        status: 'failed' as const,
        detail: `No checkpoint for ${ORG}.`,
      },
      {
        id: 'backup_freshness',
        scope: 'institutional' as const,
        status: 'ok' as const,
        detail: 'Fresh.',
      },
    ],
  };
  const summary = (readiness: Parameters<typeof ReadinessSummary>[0]['readiness']) =>
    renderToStaticMarkup(createElement(ReadinessSummary, { readiness }));

  it('says the service is running when only record-keeping checks fail, and names them plainly', () => {
    const html = summary({ ready: true, checks: service.checks, service, institutional });
    expect(html).toContain('The service is running.');
    expect(html).toContain('One record-keeping check has not passed yet.');
    expect(html).toContain('Activity log has been independently signed — failed');
    // A passing check is not listed as open, and nothing a check measured is shown.
    expect(html).not.toContain('A recent backup exists');
    expect(html).not.toContain(ORG);
    expect(html).not.toMatch(/unknown|could not check/i);
  });

  it('says the service is not working when a service check fails', () => {
    const failed = { ready: false, checks: [{ ...service.checks[0]!, status: 'failed' as const }] };
    const html = summary({ ready: false, checks: failed.checks, service: failed, institutional });
    expect(html).toContain('The service is not working properly.');
    expect(html).not.toContain('The service is running.');
  });

  it('says it could not check only when there is no usable report', () => {
    expect(summary(undefined)).toContain('We could not check right now.');
  });
});

describe('ReadinessPanel wording', () => {
  it('shows a plain label and a plain verdict, and neither the raw id nor what was measured', () => {
    const html = renderToStaticMarkup(
      createElement(ReadinessPanel, {
        title: 'Service checks',
        partition,
        readyLabel: 'Ready.',
        blockedLabel: 'Not ready.',
      }),
    );
    expect(html).toContain('Search is up to date');
    expect(html).toContain('needs attention');
    expect(html).not.toContain('<code');
    expect(html).not.toMatch(/>search_index</);
    expect(html).not.toContain('organizations=');
    expect(html).toContain('1 check run.');
  });

  it('names a check it has no label for in words, never by its code', () => {
    const html = renderToStaticMarkup(
      createElement(ReadinessPanel, {
        title: 'Service checks',
        partition: {
          ready: true,
          checks: [
            { id: 'new_check', scope: 'service' as const, status: 'ok' as const, detail: 'x' },
          ],
        },
        readyLabel: 'Ready.',
        blockedLabel: 'Not ready.',
      }),
    );
    expect(html).toContain('New check');
    expect(html).not.toMatch(/new_check</);
  });
});
