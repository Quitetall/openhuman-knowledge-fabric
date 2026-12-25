import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  markdownText,
  MASTER_DOCUMENT_PDF_ADDRESS_SPACE_MIB,
  MasterDocumentPdfRefused,
  PdfRenderSlots,
  pdfSafeMarkdown,
  renderMasterDocumentMarkdown,
  renderMasterDocumentPdf,
} from './master-document-export.js';
import type {
  MasterDocumentCitation,
  MasterDocumentReading,
  OutlinePart,
} from './master-document.js';

const BASE = 'https://kf.example';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function citation(
  n: number,
  title: string,
  extra: Partial<MasterDocumentCitation> = {},
): MasterDocumentCitation {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  return {
    objectId: id,
    objectType: 'requirement',
    kind: 'Requirement',
    title,
    displayTitle: title,
    lifecycleState: 'approved',
    state: 'Approved',
    classification: 'internal',
    verification: { verified: false, label: 'Not verified' },
    checked: { verified: false, by: null, on: null, how: null },
    revision: 3,
    createdAt: '2026-11-02T09:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    text: [],
    facts: [],
    open: false,
    needs: null,
    change: null,
    ...extra,
  } as MasterDocumentCitation;
}

function part(id: string, title: string, items: MasterDocumentCitation[]): OutlinePart {
  return {
    id,
    title,
    count: items.length,
    open: items.filter((c) => c.open).length,
    items,
    next: null,
  };
}

const product = citation(1, 'Line 4 filler', {
  objectType: 'product_system',
  kind: 'Product or system',
  text: [{ label: 'Purpose', value: 'Fills and caps 500 ml bottles.' }],
});
const leak = citation(2, 'Leak rate below 0.1 %', {
  text: [{ label: 'Statement', value: 'Each cap holds 2 bar for 30 s.' }],
  facts: [{ label: 'Priority', value: 'High' }],
  checked: { verified: true, by: 'Hélène Daubrac', on: '2026-12-02T08:00:00.000Z', how: 'review' },
  verification: {
    verified: true,
    basis: 'reviewed_individually',
    verifiedAt: '2026-12-02T08:00:00.000Z',
    verifiedBy: '00000000-0000-4000-8000-0000000000ee',
    label: 'Verified',
  },
  change: 'changed',
});
const capa = citation(3, 'Torque drift on capper', {
  objectType: 'capa',
  kind: 'Corrective action',
  state: 'Open',
  open: true,
  needs: 'assigned',
});
const hostile = citation(4, '[click](javascript:alert(1)) <script>x</script> | *bold*\n# Heading', {
  objectType: 'artifact',
  kind: 'File',
});

function reading(extra: Partial<MasterDocumentReading> = {}): MasterDocumentReading {
  return {
    format: 'kf-master-document-v2',
    asOf: '2026-12-24T12:00:00.000Z',
    reader: { name: 'Youssef Amrani', role: 'Quality engineer', organization: 'Véracier SA' },
    claim: {
      status: 'compiled',
      id: '00000000-0000-4000-8000-00000000c1a1',
      compiledAt: '2026-11-28T07:00:00.000Z',
      lastCompiledAt: '2026-12-20T07:00:00.000Z',
      corpusDigest: 'f'.repeat(64),
      memberCount: 4,
      currency: 'current',
    },
    scope: { covers: 4, readable: 4, noLongerInScope: 0, withheld: 7 },
    needsYou: 1,
    open: 1,
    since: {
      cursor: '2026-12-10T00:00:00.000Z',
      changed: 1,
      added: 0,
      left: 2,
    },
    overview: null,
    outline: {
      status: 'ready',
      definition: { id: 'master_document', version: 1 },
      subjectsVersion: 1,
      digest: 'a'.repeat(64),
      subjects: [
        {
          key: 'organization',
          kind: 'company',
          title: 'Véracier SA',
          subject: null,
          count: 2,
          open: 0,
          parts: [
            part('requirements', 'Requirements', [leak]),
            part('other', 'Other records', [hostile]),
          ],
        },
        {
          key: product.objectId,
          kind: 'subject',
          title: product.displayTitle,
          subject: product,
          count: 2,
          open: 1,
          parts: [
            part('purpose', 'Purpose', [product]),
            part('open_issues', 'Open issues', [capa]),
          ],
        },
      ],
    },
    catalogue: [],
    ...extra,
  } as MasterDocumentReading;
}

const scratch = mkdtempSync(join(tmpdir(), 'kf-md-export-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A stand-in for pandoc: a shell script, run through the same prlimit and process group. */
function fakePandoc(name: string, body: string): string {
  const path = join(scratch, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('markdownText', () => {
  it('leaves nothing a record says able to become markup', () => {
    const out = markdownText('[a](javascript:x) <b>&amp; | `c` *d* _e_ ~f~ #g \\h\nnext');
    expect(out).toBe(
      '\\[a\\](javascript:x) \\<b\\>\\&amp; \\| \\`c\\` \\*d\\* \\_e\\_ \\~f\\~ \\#g \\\\h next',
    );
    expect(out).not.toMatch(/\n/);
  });
});

describe('renderMasterDocumentMarkdown', () => {
  const md = renderMasterDocumentMarkdown(reading(), { linkBase: BASE });

  it('opens with the title block, then the contents by subject', () => {
    expect(md.startsWith('# Master document — Véracier SA\n')).toBe(true);
    expect(md).toContain('| Whose view | Youssef Amrani, Quality engineer |');
    // When it was last put together: a compilation that reused the claim counts, not only the
    // one that first compiled it (§58).
    expect(md).toContain('| Covers | 4 records, put together 20 Dec 2026 |');
    expect(md).not.toContain('28 Nov 2026');
    expect(md).toContain('7 records you could be granted, and are not — counted, never named');
    expect(md).toContain('1 open · 1 need you');
    expect(md).toContain('1 changed, 0 added, 2 left your view');
    expect(md.indexOf('## Contents')).toBeLessThan(md.indexOf('## Véracier SA'));
    expect(md).toContain('1. Véracier SA — Requirements, Other records');
    expect(md).toContain('2. Line 4 filler — Purpose, Open issues');
  });

  it('cites every record by an absolute link, with its kind, state, revision, date and check', () => {
    expect(md).toContain(`#### [Leak rate below 0.1 %](${BASE}/objects/${leak.objectId})`);
    expect(md).toContain('Changed since you last read');
    expect(md).toContain(
      '*Requirement · Approved · Revision 3 · Updated 1 Dec 2026 · Verified by Hélène Daubrac on 2 Dec 2026 (review)*',
    );
    expect(md).toContain('**Statement.** Each cap holds 2 bar for 30 s.');
    expect(md).toContain('- Priority: High');
    expect(md).toContain('## [Line 4 filler](' + `${BASE}/objects/${product.objectId})`);
    expect(md).toContain('### Open issues (1, 1 open)');
    expect(md).toContain('Open, Needs you: assigned to you');
  });

  it('shows no id, digest or code outside a link target', () => {
    const text = md.replace(/\]\([^)]*\)/g, ']');
    expect(text).not.toMatch(UUID);
    expect(text).not.toMatch(/[0-9a-f]{64}/);
    expect(text).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
  });

  it('escapes a hostile title into plain text', () => {
    expect(md).not.toMatch(/(?<!\\)\]\(javascript:/);
    expect(md).not.toContain('<script>');
    expect(md).not.toMatch(/^# Heading/m);
    expect(md).toContain(
      '\\[click\\](javascript:alert(1)) \\<script\\>x\\</script\\> \\| \\*bold\\* \\# Heading',
    );
  });

  it('refuses an outline that is not whole, and a link base that is not an origin', () => {
    const over = reading({ outline: { status: 'over_budget', budget: 2, members: 4 } });
    expect(() => renderMasterDocumentMarkdown(over, { linkBase: BASE })).toThrow(/ready outline/);
    for (const base of ['javascript:alert(1)', 'https://kf.example/path', 'kf.example']) {
      expect(() => renderMasterDocumentMarkdown(reading(), { linkBase: base })).toThrow(/origin/);
    }
  });
});

describe('pdfSafeMarkdown', () => {
  it('keeps what pdflatex sets, says some in ASCII, and counts the rest', () => {
    expect(pdfSafeMarkdown('Véracier — “acier” …  ±0,1 ‰ € ™ Œ ł Ś ő').replaced).toBe(0);
    const out = pdfSafeMarkdown('a ≥ b → c − d 中 ✓ ĸ');
    expect(out.text).toBe('a >= b -> c - d ? ? ?');
    expect(out.replaced).toBe(3);
  });
});

describe('PdfRenderSlots', () => {
  it('gives one slot per key and refuses past the total, without queueing', () => {
    const slots = new PdfRenderSlots(2);
    const a = slots.take('a');
    expect(a).toBeDefined();
    expect(slots.take('a')).toBeUndefined();
    const b = slots.take('b');
    expect(b).toBeDefined();
    expect(slots.take('c')).toBeUndefined();
    a!();
    a!();
    expect(slots.inUse).toBe(1);
    expect(slots.take('c')).toBeDefined();
  });
});

describe('renderMasterDocumentPdf', () => {
  it('makes a PDF of a document through pandoc and pdflatex', async () => {
    const md = renderMasterDocumentMarkdown(reading(), { linkBase: BASE });
    const pdf = await renderMasterDocumentPdf(md);
    expect(pdf.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.replaced).toBe(0);
  }, 120_000);

  it('leaves pandoc room beyond its heap under the address-space limit', async () => {
    // pandoc started under the render's own limits, held open on its input: by then its runtime
    // has reserved its heap and its libraries are mapped. What remains below the limit is what a
    // later thread, arena or child start has; at 1 GiB it was 25 MiB, and renders failed.
    const child = spawn(
      '/usr/bin/prlimit',
      [
        `--as=${String(MASTER_DOCUMENT_PDF_ADDRESS_SPACE_MIB * 1024 * 1024)}`,
        '--',
        '/usr/bin/pandoc',
        '+RTS',
        '-M512m',
        '-RTS',
        '--from=commonmark',
        '--to=native',
      ],
      { stdio: ['pipe', 'ignore', 'ignore'] },
    );
    try {
      const status = `/proc/${String(child.pid)}/status`;
      let peakKiB = 0;
      for (let i = 0; i < 100; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const text = readFileSync(status, 'utf8');
        const peak = Number(/^VmPeak:\s+(\d+) kB$/m.exec(text)?.[1] ?? 0);
        // prlimit has become pandoc once the name says so and the peak stops moving.
        if (/^Name:\s+pandoc$/m.test(text) && peak > 0 && peak === peakKiB) break;
        peakKiB = peak;
      }
      const headroomMiB = MASTER_DOCUMENT_PDF_ADDRESS_SPACE_MIB - peakKiB / 1024;
      expect(peakKiB).toBeGreaterThan(0);
      expect(headroomMiB).toBeGreaterThanOrEqual(256);
    } finally {
      child.stdin.end();
      await new Promise((resolve) => child.once('close', resolve));
    }
  }, 30_000);

  it('typesets every character the whitelist lets through', async () => {
    const all: string[] = [];
    for (let c = 0x20; c < 0x180; c += 1) {
      const ch = String.fromCodePoint(c);
      if (pdfSafeMarkdown(ch).text === ch) all.push(ch);
    }
    for (const ch of '–—‘’‚“”„†‡•…‰‹›€™') all.push(ch);
    const text = markdownText(all.join(''));
    const pdf = await renderMasterDocumentPdf(`# Every character\n\n${text}\n`);
    expect(pdf.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.replaced).toBe(0);
  }, 120_000);

  it('survives a pandoc that exits before reading its input', async () => {
    // Closes its input unread and is still running when the write fails: the EPIPE comes while
    // the child lives, so nothing but a handler on stdin would catch it.
    const early = fakePandoc('early.sh', 'exec 0<&-\nsleep 1\nexit 3');
    const big = 'x'.repeat(8 * 1024 * 1024);
    const error = await renderMasterDocumentPdf(big, { pandocExecutable: early }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(MasterDocumentPdfRefused);
    expect((error as MasterDocumentPdfRefused).reason).toBe('failed');
    expect((error as MasterDocumentPdfRefused).exit).toBe(3);
  });

  it('kills the whole process group at the deadline, and leaves no child behind', async () => {
    const pids = join(scratch, 'grandchild.pid');
    const slow = fakePandoc('slow.sh', `sleep 300 &\necho $! > '${pids}'\nsleep 300`);
    const started = Date.now();
    const error = await renderMasterDocumentPdf('# slow\n', {
      pandocExecutable: slow,
      timeoutMs: 1_500,
    }).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(error).toBeInstanceOf(MasterDocumentPdfRefused);
    expect((error as MasterDocumentPdfRefused).reason).toBe('timeout');
    const pid = Number(readFileSync(pids, 'utf8').trim());
    expect(pid).toBeGreaterThan(1);
    // Gone, or a zombie waiting to be reaped by init: it runs no more.
    let alive = true;
    for (let i = 0; i < 40 && alive; i += 1) {
      const stat = `/proc/${String(pid)}/stat`;
      alive = existsSync(stat) && !/^\d+ \([^)]*\) Z/.test(readFileSync(stat, 'utf8'));
      if (alive) spawnSync('sleep', ['0.05']);
    }
    expect(alive).toBe(false);
  }, 20_000);

  it('says why it failed without any of the document or of what LaTeX printed', async () => {
    const echo = fakePandoc('echo.sh', 'cat >&2\necho "! LaTeX Error: line 12" >&2\nexit 43');
    const secret = 'Confidential tolerance 0.0137 mm for Line 4';
    const error = await renderMasterDocumentPdf(`# ${secret}\n`, {
      pandocExecutable: echo,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MasterDocumentPdfRefused);
    const refused = error as MasterDocumentPdfRefused;
    expect(refused.reason).toBe('latex_error');
    expect(refused.message).toBe(
      'master document PDF refused (latex_error; exit 43): the PDF engine refused the document',
    );
    expect(refused.message).not.toContain('0.0137');
    expect(JSON.stringify(refused)).not.toContain('0.0137');
    expect(String(refused.stack)).not.toContain('0.0137');
  });

  it('refuses a missing pandoc as a missing engine', async () => {
    const error = await renderMasterDocumentPdf('# x\n', {
      pandocExecutable: join(scratch, 'no-such-pandoc'),
    }).catch((e: unknown) => e);
    expect((error as MasterDocumentPdfRefused).reason).toBe('engine_missing');
  });
});
