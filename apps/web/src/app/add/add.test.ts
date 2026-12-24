import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  addFileProblem,
  addRequestBody,
  artifactKindOf,
  isSystemFile,
  MAX_ADD_FILE_BYTES,
  MAX_FOLDER_FILES,
  mediaTypeOf,
  parseAddOutcome,
  sourcePathOf,
  titleOf,
} from '../../lib/api/add';
import { AddResults } from './add-results';
import {
  addButtonLabel,
  isRetryable,
  plainReason,
  summary,
  type AddRow,
  type AddRowState,
} from './result';

const ARTIFACT = '019ff405-2ec7-736e-898a-1f5687a80a48';
const EXISTING = '019ff405-2ec7-736e-898a-1f5687a80a49';

const row = (path: string, state: AddRowState, sizeBytes = 2048): AddRow => ({
  key: path,
  path,
  sizeBytes,
  state,
});

describe('/add lists what happened to each file', () => {
  const rows: AddRow[] = [
    row('Bench/notes.txt', {
      status: 'added',
      name: 'notes.txt',
      artifactId: ARTIFACT,
      replayed: false,
    }),
    row('Bench/copy of notes.txt', {
      status: 'existing',
      name: 'copy of notes.txt',
      artifactId: EXISTING,
    }),
    row('Bench/deploy-key.txt', {
      status: 'refused',
      name: 'deploy-key.txt',
      code: 'content_refused',
      reason: plainReason('content_refused'),
    }),
    row('Bench/scan.pdf', {
      status: 'added',
      name: 'scan.pdf',
      artifactId: ARTIFACT,
      replayed: false,
      text: 'unreadable',
    }),
  ];
  const html = renderToStaticMarkup(createElement(AddResults, { rows }));

  it('links an added file to its record, and one already here to the record that holds it', () => {
    expect(html).toContain('data-add-status="added"');
    expect(html).toContain('Bench/notes.txt');
    expect(html).toContain(`href="/objects/${ARTIFACT}"`);
    expect(html).toContain('data-add-status="existing"');
    expect(html).toContain(`href="/objects/${EXISTING}"`);
    expect(html).toContain('Already here: the same file is already a record');
  });

  it('gives a refused file its reason in plain words, and keeps the code out of the words', () => {
    expect(html).toContain('data-add-status="refused"');
    expect(html).toContain('data-refusal="content_refused"');
    expect(html).toContain('Not added. It looks like it contains something that is never stored');
    // The code is for tests and support, on the row; it is never text a person reads.
    const words = html.replace(/<[^>]*>/g, ' ');
    expect(words).not.toContain('content_refused');
    expect(words).not.toMatch(/[a-z]+_[a-z]+/);
    expect(words).not.toContain(ARTIFACT);
  });

  it('says when a file was kept but its text could not be read', () => {
    expect(html).toContain('data-text="unreadable"');
    expect(html).toContain('found by its name only');
  });

  it('counts the run as it goes and when it is done', () => {
    expect(html).toContain('2 added, 1 already here, 1 not added');
    expect(
      summary([
        row('a', { status: 'added', name: 'a', artifactId: ARTIFACT, replayed: false }),
        row('b', { status: 'adding', name: 'b' }),
        row('c', { status: 'waiting', name: 'c' }),
      ]),
    ).toBe('Adding 2 of 3 files — 1 added so far');
    expect(summary([row('a', { status: 'waiting', name: 'a' })])).toBe('1 file waiting');
    expect(
      summary([
        row('a', { status: 'added', name: 'a', artifactId: ARTIFACT, replayed: false }),
        row('b', { status: 'added', name: 'b', artifactId: ARTIFACT, replayed: false }),
      ]),
    ).toBe('All 2 files added');
  });

  it('offers to try again only what may succeed on a second try', () => {
    const refused = (code: string): AddRowState => ({
      status: 'refused',
      name: 'x',
      code,
      reason: plainReason(code),
    });
    expect(isRetryable(refused('unavailable'))).toBe(true);
    expect(isRetryable(refused('content_refused'))).toBe(false);
    expect(isRetryable({ status: 'waiting', name: 'x' })).toBe(false);
    // An unknown code still reads as plain words.
    expect(plainReason('something_new')).toBe('It couldn’t be added.');
  });

  it('renders nothing before anything was chosen', () => {
    expect(renderToStaticMarkup(createElement(AddResults, { rows: [] }))).toBe('');
  });
});

describe('a folder is many files, each added on its own', () => {
  it('leaves out hidden and system files wherever they sit in the folder', () => {
    for (const path of [
      'Photos/.DS_Store',
      'Photos/Thumbs.db',
      'Photos/desktop.ini',
      'Docs/~$offer.docx',
      'Docs/.git/config',
      'Docs/__MACOSX/a.pdf',
      '.hidden/a.pdf',
    ]) {
      expect(isSystemFile(path), path).toBe(true);
    }
    expect(isSystemFile('Docs/2024/offer.docx')).toBe(false);
    expect(MAX_FOLDER_FILES).toBe(1000);
  });

  it('keeps where a file sat in its folder as its source path, and sends every file asking first', () => {
    expect(sourcePathOf('Docs/2024/offer.pdf', 'offer.pdf')).toBe('Docs/2024/offer.pdf');
    expect(sourcePathOf('offer.pdf', 'offer.pdf')).toBeUndefined();
    expect(sourcePathOf(undefined, 'offer.pdf')).toBeUndefined();
    expect(sourcePathOf('Docs\\..\\./a\u0007b.pdf', 'ab.pdf')).toBe('Docs/ab.pdf');
    expect(sourcePathOf('x/'.repeat(600), 'x')).toBeUndefined();
    const body = addRequestBody({
      name: 'offer.pdf',
      statedType: 'application/pdf',
      bytes: new TextEncoder().encode('%PDF-1.4'),
      classification: 'internal',
      note: '',
      sourcePath: 'Docs/2024/offer.pdf',
    });
    expect(body['sourcePath']).toBe('Docs/2024/offer.pdf');
    expect(body['title']).toBe('offer.pdf');
    expect(body['skipIfPresent']).toBe(true);
  });

  it('reads an answer naming a record already here, and the text state when the API gives it', () => {
    expect(parseAddOutcome({ artifactId: EXISTING, existing: true, replayed: false })).toEqual({
      artifactId: EXISTING,
      existing: true,
      replayed: false,
    });
    expect(parseAddOutcome({ artifactId: ARTIFACT, replayed: true, text: 'unreadable' })).toEqual({
      artifactId: ARTIFACT,
      existing: false,
      replayed: true,
      text: 'unreadable',
    });
    // A text state it does not know is left out rather than shown.
    expect(parseAddOutcome({ artifactId: ARTIFACT, text: 'sideways' })).not.toHaveProperty('text');
    expect(() => parseAddOutcome({ artifactId: 'not-a-uuid' })).toThrow();
  });
});

describe('an added file is one ingest of the file alone', () => {
  const bytes = new TextEncoder().encode('torque 4.2 Nm');

  it('asks for no document number, class or owning role, and leaves the replay key to the API', () => {
    const body = addRequestBody({
      name: 'bench notes.txt',
      statedType: '',
      bytes,
      classification: 'internal',
      note: '  from the AV-3000 bench ',
    });
    expect(Object.keys(body).sort()).toEqual(
      [
        'artifactKind',
        'classification',
        'contentBase64',
        'mediaType',
        'reason',
        'skipIfPresent',
        'title',
      ].sort(),
    );
    expect(body['title']).toBe('bench notes.txt');
    expect(body['mediaType']).toBe('text/plain');
    expect(body['artifactKind']).toBe('document');
    expect(body['reason']).toBe('from the AV-3000 bench');
    expect(Buffer.from(String(body['contentBase64']), 'base64').toString()).toBe('torque 4.2 Nm');
  });

  it('refuses before sending what the API would refuse anyway, with the API’s code', () => {
    expect(addFileProblem({ bytes, classification: 'confidential' }, 'internal')?.code).toBe(
      'classification_not_granted',
    );
    expect(
      addFileProblem({ bytes: new Uint8Array(), classification: 'public' }, 'internal')?.code,
    ).toBe('empty_file');
    expect(
      addFileProblem(
        { bytes: new Uint8Array(MAX_ADD_FILE_BYTES + 1), classification: 'public' },
        'internal',
      )?.code,
    ).toBe('file_too_large');
    expect(addFileProblem({ bytes, classification: 'internal' }, 'internal')).toBeUndefined();
  });

  it('names and types a file from what it is', () => {
    expect(titleOf('  a\u0000b\tc.pdf ')).toBe('a b c.pdf');
    expect(titleOf('x'.repeat(300))).toHaveLength(240);
    expect(titleOf('   ')).toBe('Untitled file');
    expect(mediaTypeOf('scan.PDF', '')).toBe('application/pdf');
    expect(mediaTypeOf('photo.jpg', 'image/jpeg')).toBe('image/jpeg');
    expect(mediaTypeOf('blob', '')).toBe('application/octet-stream');
    expect(artifactKindOf('image/jpeg')).toBe('other');
    expect(artifactKindOf('text/markdown')).toBe('document');
  });
});

describe('the add button', () => {
  it('says "files" before any is chosen, and counts them after', () => {
    expect(addButtonLabel(0)).toBe('Add files');
    expect(addButtonLabel(1)).toBe('Add 1 file');
    expect(addButtonLabel(3)).toBe('Add 3 files');
    expect(addButtonLabel(1200)).toBe('Add 1,200 files');
  });
});
