/**
 * The real content the receipts steps put on a host: Knowledge Fabric's own documents, read from
 * this checkout, never invented text. What each builder makes is the same bytes every time for the
 * same release and checkout, so the host's "already here" answers a rerun and nothing lands twice.
 *
 *   runbookPdf      docs/deployment/private-host.md as a PDF, its first line naming the release
 *   RUNBOOK_FOLDER  a handful of KF's deployment runbooks, imported as a folder
 *   CHECKLIST       the v1.0 checklist, one work item per feature
 *   voiceNoteWav    a spoken note of the release, by the workstation's speech synthesizer
 *   diagramSvg      KF's layers diagram (docs/assets/layers.svg), photographed by the browser
 *
 * What this does not do: render Markdown as a typeset document. The PDF is the runbook's text in
 * Courier, wrapped to the page, which is what a text layer needs to be read and searched.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { receiptTitle } from './rules.mjs';

/** The runbook made into the PDF, and words a search for it can use. */
export const RUNBOOK = {
  path: 'docs/deployment/private-host.md',
  subject: 'private-host runbook',
  /** A sentence of its text, which the record must show. */
  phrase: 'This is the deployment contract for the first shared dogfood host.',
  /** A word only this runbook uses among KF's documents (tests check both against the file). */
  word: 'userfaultfd',
  /** The runbook's subject in other words: none of them is a rare word of the runbook. */
  paraphrase:
    'rules for running our knowledge platform on a rented server reachable only privately',
  /** A question Ask should answer from the runbook. */
  question: 'How should the first shared host be reached, and where do its off-site backups go?',
};

/**
 * KF's deployment runbooks imported as one folder. Chosen because nothing in them is refused on
 * the way in and nothing in them breaks the page rule when a page quotes them (no raw ids or
 * digests); the PDF's runbook is left out so a search for it finds the PDF.
 */
export const RUNBOOK_FOLDER = {
  name: 'Knowledge Fabric runbooks',
  files: [
    'docs/deployment/first-host-runbook.md',
    'docs/deployment/backup-custody.md',
    'docs/deployment/retrieval-startup.md',
    'docs/deployment/dogfood-vm.md',
    'docs/deployment/worker-queue-backup.md',
  ],
};

/** The v1.0 checklist work list, and its items: the owner's done-when, one item per feature. */
export const CHECKLIST = {
  key: 'KFV1',
  title: 'Knowledge Fabric v1.0 checklist',
  items: [
    'Sign-in (code, Remember me, passkeys, Google)',
    'Capture (upload, phone photo and voice note, folder import)',
    'Read (record page, history, verification)',
    'Search by words and by meaning',
    'Ask with citations on an allowed model',
    'Master document',
    'Work items, Needs you, one-click verify',
    'Agents over MCP with an in-app token',
    'People (invite, Start Here, qualification, role presets)',
    'Notifications (push, email digest)',
    'Install on Windows and iPhone',
  ],
};

/** The phone capture's words and file names, for one release. */
export function phoneCapture(release) {
  return {
    body: receiptTitle(
      release,
      'a phone capture of the Knowledge Fabric layers diagram, with a spoken note about this release',
    ),
    photoName: `${receiptTitle(release, 'Knowledge Fabric layers diagram')}.png`,
    speech:
      `This is a voice note from the Knowledge Fabric receipts member, recorded on a phone, ` +
      `for release ${release.split(/[._+-]/).join(' ')}. It says that a photo and a voice note ` +
      `captured on a phone reach this host and can be seen and heard on their records.`,
  };
}

// ── Markdown as lines of text ────────────────────────────────────────────────────────────────

/** Characters a PDF standard font has under WinAnsiEncoding outside Latin-1, by code. */
const WIN_ANSI = new Map([
  ['€', 0x80],
  ['‚', 0x82],
  ['ƒ', 0x83],
  ['„', 0x84],
  ['…', 0x85],
  ['†', 0x86],
  ['‡', 0x87],
  ['ˆ', 0x88],
  ['‰', 0x89],
  ['Š', 0x8a],
  ['‹', 0x8b],
  ['Œ', 0x8c],
  ['Ž', 0x8e],
  ['‘', 0x91],
  ['’', 0x92],
  ['“', 0x93],
  ['”', 0x94],
  ['•', 0x95],
  ['–', 0x96],
  ['—', 0x97],
  ['˜', 0x98],
  ['™', 0x99],
  ['š', 0x9a],
  ['›', 0x9b],
  ['œ', 0x9c],
  ['ž', 0x9e],
  ['Ÿ', 0x9f],
]);

/** What stands for a character the font cannot draw: readable, never dropped silently. */
const SPELLED = new Map([
  ['→', '->'],
  ['←', '<-'],
  ['↔', '<->'],
  ['⇒', '=>'],
  ['≥', '>='],
  ['≤', '<='],
  ['≠', '!='],
  ['×', 'x'],
  ['−', '-'],
  ['✓', 'v'],
  ['✗', 'x'],
  ['│', '|'],
  ['─', '-'],
  ['┌', '+'],
  ['┐', '+'],
  ['└', '+'],
  ['┘', '+'],
  ['├', '+'],
  ['┤', '+'],
  ['┬', '+'],
  ['┴', '+'],
  ['┼', '+'],
  ['▼', 'v'],
  ['▲', '^'],
  ['§', '§'],
  ['\u00a0', ' '],
  ['\u2009', ' '],
  ['\u202f', ' '],
]);

/** One character as a WinAnsi byte, or the ASCII that spells it. */
function winAnsi(character) {
  const spelled = SPELLED.get(character);
  if (spelled !== undefined && spelled !== character) return spelled;
  const code = character.codePointAt(0) ?? 0x3f;
  if (code < 0x80) return character;
  if (code >= 0xa0 && code <= 0xff) return character;
  const mapped = WIN_ANSI.get(character);
  return mapped === undefined ? '?' : String.fromCharCode(mapped);
}

/** A string as Latin-1 text a PDF string can carry (WinAnsi bytes). */
export function toWinAnsi(text) {
  return [...text].map(winAnsi).join('');
}

/** Wrap one line of text at `width` characters, at spaces where it can. */
function wrap(line, width) {
  if (line.length <= width) return [line];
  const out = [];
  let rest = line;
  const indent = (/^\s*/.exec(line)?.[0] ?? '').slice(0, 8);
  while (rest.length > width) {
    let cut = rest.lastIndexOf(' ', width);
    if (cut <= indent.length) cut = width;
    out.push(rest.slice(0, cut).trimEnd());
    rest = `${indent}${rest.slice(cut).trimStart()}`;
  }
  out.push(rest);
  return out;
}

/**
 * Markdown as the lines a reader sees: headings and paragraphs as text, list bullets kept, code
 * blocks kept as they are, fence lines and link targets dropped, all wrapped at `width`.
 */
export function markdownLines(markdown, width = 84) {
  const lines = [];
  let fenced = false;
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    let line = raw.replace(/\t/g, '    ');
    if (!fenced) {
      line = line
        .replace(/^#{1,6}\s+/, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1');
    }
    lines.push(...wrap(toWinAnsi(line.trimEnd()), width));
  }
  return lines;
}

// ── A small, valid PDF ───────────────────────────────────────────────────────────────────────

/** A PDF string literal's body: backslash, parentheses escaped. */
function pdfString(text) {
  return text.replace(/[\\()]/g, (c) => `\\${c}`);
}

/**
 * A valid PDF of plain text: Courier 10 pt on US Letter, 57 lines a page, WinAnsiEncoding, every
 * cross-reference offset computed, and no date or random id in it, so the same lines always make
 * the same bytes. pdftotext reads its text layer as it was written.
 */
export function pdfFromLines(lines, { title } = {}) {
  const perPage = 57;
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesObject = add('');
  const font = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  );
  const info =
    title === undefined
      ? undefined
      : add(`<< /Title (${pdfString(toWinAnsi(title))}) /Producer (Knowledge Fabric receipts) >>`);
  const kids = [];
  for (let start = 0; start < Math.max(lines.length, 1); start += perPage) {
    const ops = ['BT', '/F1 10 Tf', '12 TL', '54 738 Td'];
    for (const line of lines.slice(start, start + perPage)) {
      ops.push(line === '' ? 'T*' : `(${pdfString(line)}) Tj T*`);
    }
    ops.push('ET');
    const stream = ops.join('\n');
    const content = add(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesObject} 0 R /MediaBox [0 0 612 792] ` +
          `/Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObject} 0 R >>`;
  objects[pagesObject - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${info === undefined ? '' : ` /Info ${info} 0 R`} >>\n`;
  out += `startxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * The private-host runbook as this release's PDF: a first line saying what it is and for which
 * release, then the runbook's own text. Same checkout and release, same bytes.
 */
export function runbookPdf(repo, release) {
  const title = receiptTitle(release, RUNBOOK.subject);
  const markdown = readFileSync(join(repo, RUNBOOK.path), 'utf8');
  const lines = [
    toWinAnsi(`Knowledge Fabric, ${RUNBOOK.path}`),
    toWinAnsi(
      `Added by the receipts member to show that a PDF can be added on release ${release}.`,
    ),
    '',
    ...markdownLines(markdown),
  ];
  return { name: `${title}.pdf`, title: `${title}.pdf`, buffer: pdfFromLines(lines, { title }) };
}

/** The runbook folder's files from this checkout: path in the folder, and bytes. */
export function runbookFolderFiles(repo) {
  return RUNBOOK_FOLDER.files.map((path) => {
    const full = join(repo, path);
    if (!existsSync(full) || !statSync(full).isFile())
      throw new Error(`${path} is not in this checkout`);
    return { name: path.split('/').at(-1), bytes: readFileSync(full) };
  });
}

/** The layers diagram's SVG, as KF's README shows it. */
export function diagramSvg(repo) {
  return readFileSync(join(repo, 'docs/assets/layers.svg'), 'utf8');
}

// ── A spoken note ────────────────────────────────────────────────────────────────────────────

/** A WAV's length in seconds, from its header (PCM only). */
export function wavSeconds(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV file');
  }
  let offset = 12;
  let byteRate;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') byteRate = buffer.readUInt32LE(offset + 16);
    if (id === 'data' && byteRate !== undefined)
      return Math.min(size, buffer.length - offset - 8) / byteRate;
    offset += 8 + size + (size % 2);
  }
  throw new Error('the WAV file has no audio');
}

/**
 * `text` spoken by the workstation's speech synthesizer (espeak-ng, else espeak) into `path`, as
 * 16-bit PCM WAV for Chromium's fake microphone. Answers what made it, or undefined when no
 * synthesizer is installed (the caller then says the voice note could not be made).
 */
export function speak(text, path) {
  for (const program of ['espeak-ng', 'espeak']) {
    const made = spawnSync(program, ['-v', 'en-gb', '-s', '150', '-w', path, text], {
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 60_000,
    });
    if (made.status === 0 && existsSync(path) && statSync(path).size > 44) {
      return {
        what: `speech by ${program}: “${text}”`,
        seconds: wavSeconds(readFileSync(path)),
      };
    }
  }
  return undefined;
}

/**
 * The fallback when no speech synthesizer is installed: a 440 Hz tone of `seconds`, 16-bit PCM
 * mono at 16 kHz. It is not speech, and the receipt says so.
 */
export function toneWav(seconds = 4) {
  const rate = 16_000;
  const samples = Math.round(seconds * rate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), 44 + i * 2);
  }
  return buffer;
}
