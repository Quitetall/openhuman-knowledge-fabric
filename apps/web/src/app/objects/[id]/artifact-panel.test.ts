import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseObjectView } from '../../../lib/api/object-views.js';
import { formatSize, revisionWords } from './artifact-panel.js';
import { ObjectViewContent } from './object-view-content.js';

const PDF = '01a0d661-9046-7739-a1a9-789267c99d1a';
const TEXT = '01a0d661-935b-70eb-a39c-27f09ed5ad0a';

function member(objectId: string, title: string, mediaType: string, label: string | null) {
  return {
    objectId,
    objectType: 'artifact',
    classification: 'internal',
    contentDigest: 'd'.repeat(64),
    itemState: 'included',
    title,
    content: {
      'content.artifact_version': [
        {
          sha256: 'ab'.repeat(32),
          media_type: mediaType,
          size_bytes: 5822,
          version_no: 1,
          revision_label: label,
        },
      ],
    },
  };
}

function view(subject: ReturnType<typeof member>, related: ReturnType<typeof member>) {
  return parseObjectView({
    result: {
      projectionDigest: 'p'.repeat(64),
      source: { corpusDigest: 'c'.repeat(64) },
      sections: [
        { id: 'subject', members: [subject] },
        { id: 'relationships', members: [related] },
      ],
      edges: [{ sourceId: TEXT, targetId: PDF, relationType: 'derived_from' }],
    },
    facets: {},
  });
}

const pdf = member(PDF, 'Suspension notice', 'application/pdf', null);
const text = member(
  TEXT,
  'Suspension notice — extracted text',
  'text/plain',
  'extracted:pdftotext',
);

describe('artifact file panel', () => {
  it('offers the PDF to open and download, and shows its extracted text as machine output', () => {
    const v = view(pdf, text);
    const html = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: v,
        artifact: {
          file: {
            mediaType: 'application/pdf',
            sizeBytes: 5822,
            sha256: 'ab'.repeat(32),
            versionNo: 1,
            revisionLabel: null,
          },
          derivation: { extractedTextId: TEXT },
          text: {
            kind: 'shown',
            artifactId: TEXT,
            text: 'Objet : suspension <du contrat>',
            truncated: false,
            limitBytes: 204_800,
          },
        },
      }),
    );
    expect(html).toContain(`href="/documents/${PDF}/source?disposition=inline"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain(`href="/documents/${PDF}/source"`);
    expect(html).toContain('PDF document · 5,822 bytes (5.7 KiB) · as received');
    // The media type and digest are there on request, under File details, and nowhere above it.
    const [above, details] = html.split('<summary>File details</summary>');
    expect(above).not.toContain('application/pdf');
    expect(above).not.toContain('abab');
    expect(details).toContain('application/pdf');
    expect(details).toContain('ab'.repeat(32));
    expect(html).toContain(`href="/objects/${TEXT}"`);
    expect(html).toContain('Suspension notice — extracted text');
    expect(html).toContain('extracted by machine');
    // Text is rendered as text, never as markup.
    expect(html).toContain('Objet : suspension &lt;du contrat&gt;');
  });

  it('links a text artifact back to the PDF it was extracted from', () => {
    const html = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: view(text, pdf),
        artifact: {
          derivation: { extractedFromId: PDF },
          text: { kind: 'unavailable', artifactId: TEXT, reason: 'Access denied' },
        },
      }),
    );
    expect(html).toContain('Extracted from');
    expect(html).toContain(`href="/objects/${PDF}"`);
    expect(html).toContain('The text could not be shown: Access denied');
    expect(html).toContain('No retained file version is visible');
  });

  it('leaves the generic projection alone when there is no artifact data', () => {
    const html = renderToStaticMarkup(createElement(ObjectViewContent, { view: view(pdf, text) }));
    expect(html).not.toContain('data-artifact-panel');
    expect(html).toContain('Relationships');
  });

  function single(subject: ReturnType<typeof member>) {
    return parseObjectView({
      result: {
        projectionDigest: 'p'.repeat(64),
        source: { corpusDigest: 'c'.repeat(64) },
        sections: [{ id: 'subject', members: [subject] }],
        edges: [],
      },
      facets: {},
    });
  }

  function file(mediaType: string) {
    return {
      mediaType,
      sizeBytes: 5822,
      sha256: 'ab'.repeat(32),
      versionNo: 1,
      revisionLabel: null,
    };
  }

  it('shows a photo in place, sized to the page, with the record’s title as its alt text', () => {
    const photo = member(PDF, 'Photo: leak under press 4', 'image/jpeg', null);
    const html = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: single(photo),
        artifact: { file: file('image/jpeg'), derivation: {} },
      }),
    );
    expect(html).toContain(`src="/documents/${PDF}/source?disposition=inline"`);
    expect(html).toContain('alt="Photo: leak under press 4"');
    expect(html).toContain('max-width:100%');
    expect(html).toContain('Photo (JPEG) · 5,822 bytes (5.7 KiB) · as received');
    expect(html).not.toContain('<audio');
  });

  it('plays a voice note in place, through the same authorized source, and offers no viewer', () => {
    const voice = member(PDF, 'Voice note: hall B', 'audio/webm', null);
    const html = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: single(voice),
        artifact: { file: file('audio/webm'), derivation: {} },
      }),
    );
    expect(html).toMatch(/<audio[^>]*controls/);
    expect(html).toContain(`src="/documents/${PDF}/source?disposition=inline"`);
    expect(html).toContain('aria-label="Voice note: hall B"');
    expect(html).toContain('Voice note (WebM)');
    expect(html).not.toContain('data-artifact-link="open"');
    expect(html).toContain('data-artifact-link="download"');
  });

  it('shows the text read from a PDF, labelled as machine output', () => {
    const html = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: single(pdf),
        artifact: {
          file: file('application/pdf'),
          derivation: {},
          parsed: { text: 'Rapport <annuel>\n\nÉmissions', truncated: true },
        },
      }),
    );
    expect(html).toContain('Text read from this file');
    expect(html).toContain('read out of the file by machine');
    expect(html).toContain('Rapport &lt;annuel&gt;');
    expect(html).toContain('Showing the beginning only');
    expect(html).not.toContain('data-artifact-text="unread"');
  });

  it('says plainly when a PDF’s text could not be read, and says nothing for a photo', () => {
    const unread = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: single(pdf),
        artifact: {
          file: file('application/pdf'),
          derivation: {},
          parsed: { text: null, truncated: false },
        },
      }),
    );
    expect(unread).toContain('data-artifact-text="unread"');
    expect(unread).toContain('couldn’t be read, so search finds it by its name only');
    const photo = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: single(member(PDF, 'Photo', 'image/png', null)),
        artifact: {
          file: file('image/png'),
          derivation: {},
          parsed: { text: null, truncated: false },
        },
      }),
    );
    expect(photo).not.toContain('data-artifact-text="unread"');
  });

  it('never shows a related record by its id when the reader cannot name it', () => {
    const html = renderToStaticMarkup(
      createElement(ObjectViewContent, {
        view: single(text),
        artifact: { derivation: { extractedFromId: PDF } },
      }),
    );
    expect(html).toContain('another record');
    expect(html).not.toContain(`>${PDF}<`);
  });

  it('says how a version came to be in words, never by its label code', () => {
    expect(revisionWords(file('image/jpeg'))).toBe('as received');
    expect(revisionWords({ ...file('text/plain'), revisionLabel: 'extracted:pdftotext' })).toBe(
      'text extracted by machine',
    );
    expect(revisionWords({ ...file('application/pdf'), revisionLabel: 'B', versionNo: 3 })).toBe(
      'revision B, version 3',
    );
  });

  it('states sizes exactly, with a readable unit above a kibibyte', () => {
    expect(formatSize(512)).toBe('512 bytes');
    expect(formatSize(204_800)).toBe('204,800 bytes (200.0 KiB)');
    expect(formatSize(3 * 1024 * 1024)).toBe('3,145,728 bytes (3.0 MiB)');
  });
});
