import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { InMemoryObjectStore, digestOf } from '@kf/artifacts';
import { withTransaction } from '@kf/database';
import {
  atomsFromPandoc,
  createDocumentActionAtoms,
  documentConversionLossDigest,
  documentProjectionDigest,
  type DocumentParser,
} from '@kf/documents';
import { createFabricDispatcher } from '@kf/orchestrator';
import { loadProjectionDefinitions } from '@kf/projections';
import { registerExperienceRoutes } from '../../apps/api/src/routes/experience.js';
import { registerSearchRoutes } from '../../apps/api/src/routes/search.js';
import { bindReader, seedFixtures, startHarness, type Fixtures, type Harness } from './harness.js';

/**
 * A file and its extracted text are one item to a reader, titled in words (record-titles.ts).
 *
 * The Véracier tour showed every ingested PDF twice — once as the PDF, once as its text, titled
 * "… · certificats/electropulse_carbon_trust_2024.pdf — texte extrait (pdftotext)" — on Home, in
 * search and in the master document. The text stays its own record (SAS §48, §52.4: a PDF's words
 * reach search only through it); these tests pin how the three surfaces PRESENT it, through the
 * real routes over the real database, with titles stored the way the fixture loader stores them:
 *
 *   1. search: a PDF and its text both matching come back as ONE hit, the PDF, titled without its
 *      path, carrying the text as `extractedText` and the text's passage; every list (ranked,
 *      lexical, the legacy `hits`) does this, and the lexical `total` still counts both records;
 *   2. search: a text matching without its PDF is labelled "Text of <the PDF's title>";
 *   3. Home (Recent record) lists the PDF and not its text;
 *   4. the master document's section lists the PDF and not its text, and does not count the text
 *      as no longer in scope;
 *   5. the Roles page names a role's scope as search names it: a PDF without its path, a text
 *      after its PDF.
 *
 * Not covered here: a text whose source the reader may not read (titled from its own title; the
 * pure case is in apps/api/src/routes/record-titles.test.ts), and the web's rendering.
 */

let h: Harness;
let f: Fixtures;
let search: FastifyInstance;
let experience: FastifyInstance;
const store = new InMemoryObjectStore();
const ARTIFACT = join(
  import.meta.dirname,
  '..',
  '..',
  'generated',
  'projections',
  'knowledge-fabric.projections.json',
);

/** text/plain as one paragraph per line; everything else declined (a PDF has no parse here). */
const parser: DocumentParser = {
  async parse(bytes, mediaType) {
    if (mediaType !== 'text/plain') return undefined;
    const lines = bytes
      .toString('utf8')
      .split('\n')
      .filter((line) => line.trim() !== '');
    const atoms = atomsFromPandoc({
      'pandoc-api-version': [1, 23, 1],
      blocks: lines.map((line) => ({
        t: 'Para',
        c: line
          .trim()
          .split(/\s+/)
          .flatMap((word, index) =>
            index === 0 ? [{ t: 'Str', c: word }] : [{ t: 'Space' }, { t: 'Str', c: word }],
          ),
      })),
    });
    const claims = atoms.map(({ digest: _digest, ...claim }) => claim);
    return {
      parser: 'test-parser',
      parserVersion: '1',
      projectionContract: 'test.atoms.v1',
      sourceDigest: digestOf(bytes),
      atoms,
      conversionLoss: [],
      lossDigest: documentConversionLossDigest([]),
      contentDigest: documentProjectionDigest('test.atoms.v1', claims, []),
    };
  },
};

const dispatcher = () =>
  createFabricDispatcher(h.pool, createDocumentActionAtoms({ store, parser }));

async function attach(
  title: string,
  bytes: Buffer,
  mediaType: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const sha256 = digestOf(bytes);
  const storageUri = `ingest/${f.organizationId}/${sha256}`;
  await store.put(storageUri, bytes, mediaType);
  const result = await dispatcher()({
    actorId: f.reviewerId,
    actingRoleId: f.reviewerRoleId,
    organizationId: f.organizationId,
    maxClassification: 'restricted',
    targetIds: [],
    actionType: 'attach_evidence',
    idempotencyKey: `extracted-text-${randomUUID()}`,
    payload: {
      title,
      artifact_kind: 'document',
      classification: 'internal',
      sha256,
      size_bytes: bytes.length,
      media_type: mediaType,
      storage_uri: storageUri,
      ...extra,
    },
  });
  const id = result.objectIds[0]!;
  await withTransaction(h.pool, async (tx) => {
    await bindReader(tx, f, f.reviewerId);
    await tx.query('select search.index_object($1)', [id]);
  });
  return id;
}

// Stored as fixtures/veracier/load.mjs stores them: label — entity · path, and the text after it.
const PDF_A = 'Electropulse carbon trust — UK · certificats/electropulse_carbon_trust_2024.pdf';
const PDF_B = 'Certificat matière — US · us_02/material_cert_av3000_lot7.pdf';
let pdfA: string;
let textA: string;
let pdfB: string;
let textB: string;

const reviewer = () => ({
  actorId: f.reviewerId,
  actingRoleId: f.reviewerRoleId,
  organizationId: f.organizationId,
  maxClassification: 'restricted',
  authentication: { authenticatedAt: undefined, assuranceLevel: undefined, methods: [] },
});

beforeAll(async () => {
  h = await startHarness();
  f = await seedFixtures(h.adminPool);
  pdfA = await attach(PDF_A, Buffer.from('%PDF-1.4 scanned, no text layer A'), 'application/pdf');
  textA = await attach(
    `${PDF_A} — texte extrait (pdftotext)`,
    Buffer.from('Electropulse carbon trust certificate\nEmpreinte carbone vérifiée 2024\n'),
    'text/plain',
    { derived_from: pdfA },
  );
  pdfB = await attach(PDF_B, Buffer.from('%PDF-1.4 scanned, no text layer B'), 'application/pdf');
  textB = await attach(
    `${PDF_B} — texte extrait (ocr)`,
    Buffer.from('Inconel tensile coupon results\nLot seven heat treatment\n'),
    'text/plain',
    { derived_from: pdfB },
  );
  search = Fastify();
  await registerSearchRoutes(search, { pool: h.pool, identify: async () => reviewer() });
  await search.ready();
  experience = Fastify({ logger: false });
  registerExperienceRoutes(experience, {
    pool: h.pool,
    projections: loadProjectionDefinitions(ARTIFACT),
    identify: async () => reviewer(),
  });
  await experience.ready();
}, 240_000);

afterAll(async () => {
  await search?.close();
  await experience?.close();
  await h?.stop();
});

interface Hit {
  objectId: string;
  title: string;
  displayTitle: string;
  excerpt?: string;
  extractedText?: { objectId: string; displayTitle: string };
  extractedFrom?: { objectId: string; displayTitle: string };
}

async function searchFor(q: string) {
  const response = await search.inject({
    method: 'GET',
    url: `/search?q=${encodeURIComponent(q)}`,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    hits: Hit[];
    ranked: { hits: Hit[] };
    lexical: { hits: Hit[]; total: number };
  };
}

describe('an extracted text is shown under its file, and titles are words', () => {
  it('search: a PDF and its text matching are one hit, the PDF, carrying the text', async () => {
    const body = await searchFor('electropulse carbon trust');
    // Both records matched: the count is of records, and is unchanged.
    expect(body.lexical.total).toBe(2);
    for (const list of [body.ranked.hits, body.lexical.hits, body.hits]) {
      expect(list.map((hit) => hit.objectId)).toEqual([pdfA]);
      const [hit] = list;
      expect(hit!.title).toBe(PDF_A);
      expect(hit!.displayTitle).toBe('Electropulse carbon trust — UK');
      expect(hit!.extractedText).toEqual({
        objectId: textA,
        displayTitle: 'Text of Electropulse carbon trust — UK',
      });
      // The PDF has no words of its own in the index; its text's passage is shown.
      expect(hit!.excerpt).toMatch(/carbon/i);
    }
  });

  it('search: a text matching without its PDF is labelled after the PDF', async () => {
    const body = await searchFor('inconel tensile coupon');
    expect(body.ranked.hits.map((hit) => hit.objectId)).toEqual([textB]);
    const [hit] = body.ranked.hits;
    expect(hit!.displayTitle).toBe('Text of Certificat matière — US');
    expect(hit!.extractedFrom).toEqual({
      objectId: pdfB,
      displayTitle: 'Certificat matière — US',
    });
  });

  it('Home: Recent record lists each PDF once and not its text', async () => {
    const response = await experience.inject({ method: 'GET', url: '/dashboard' });
    expect(response.statusCode).toBe(200);
    const panels = (response.json() as { panels: { id: string; records?: Hit[] }[] }).panels;
    const recent = panels.find((panel) => panel.id === 'recent_record')!.records!;
    const ids = recent.map((record) => (record as unknown as { id: string }).id);
    expect(ids).toEqual(expect.arrayContaining([pdfA, pdfB]));
    expect(ids).not.toContain(textA);
    expect(ids).not.toContain(textB);
    const a = recent.find((record) => (record as unknown as { id: string }).id === pdfA)!;
    expect(a.displayTitle).toBe('Electropulse carbon trust — UK');
    expect(a.extractedText?.objectId).toBe(textA);
  });

  it('the master document lists the PDF under its type, its text folded in, none "no longer in scope"', async () => {
    const compiled = await dispatcher()({
      actionType: 'compile_master_record',
      actorId: f.reviewerId,
      actingRoleId: f.reviewerRoleId,
      targetIds: [f.reviewerId],
      organizationId: f.organizationId,
      maxClassification: 'restricted',
      idempotencyKey: `compile-${randomUUID()}`,
      reason: 'extracted-text suite: compile the reviewer’s master record',
      payload: {},
    });
    expect(compiled.status).toBe('applied');
    const response = await experience.inject({ method: 'GET', url: '/master-document' });
    expect(response.statusCode).toBe(200);
    // The document by subject (KF-ADR-0045): every item of every part, the files among them.
    const body = response.json() as {
      scope: { noLongerInScope: number };
      outline: {
        status: string;
        subjects: { parts: { items: (Hit & { objectType: string })[] }[] }[];
      };
    };
    expect(body.outline.status).toBe('ready');
    const items = body.outline.subjects.flatMap((s) => s.parts.flatMap((p) => p.items));
    const ids = items.map((item) => item.objectId);
    expect(ids).toEqual(expect.arrayContaining([pdfA, pdfB]));
    expect(ids).not.toContain(textA);
    expect(ids).not.toContain(textB);
    expect(body.scope.noLongerInScope).toBe(0);
    expect(items.find((item) => item.objectId === pdfB)?.extractedText?.objectId).toBe(textB);
  });

  // Last: it gives a role a preset, which nothing above reads.
  it('Roles: a role’s scope is named as search names it, so a record picked by title is listed by it', async () => {
    for (const scope of [pdfB, textA]) {
      const granted = await dispatcher()({
        actionType: 'grant_role_scope',
        actorId: f.reviewerId,
        actingRoleId: f.reviewerRoleId,
        targetIds: [f.organizationId, scope],
        organizationId: f.organizationId,
        maxClassification: 'restricted',
        idempotencyKey: `grant-${randomUUID()}`,
        reason: 'extracted-text suite: a role reads one record',
        payload: { role_id: 'reviewer', capability: 'read' },
      });
      expect(granted.status).toBe('applied');
    }
    const response = await experience.inject({ method: 'GET', url: '/roles' });
    expect(response.statusCode).toBe(200);
    const roles = (
      response.json() as {
        roles: {
          roleId: string;
          templates: { scopeObjectId: string; scopeTitle: string | null }[];
        }[];
      }
    ).roles;
    const titles = new Map(
      roles
        .find((role) => role.roleId === 'reviewer')!
        .templates.map((template) => [template.scopeObjectId, template.scopeTitle]),
    );
    // The PDF without its path, and the text after its PDF: what search showed for each.
    expect(titles.get(pdfB)).toBe('Certificat matière — US');
    expect(titles.get(textA)).toBe('Text of Electropulse carbon trust — UK');
  });
});
