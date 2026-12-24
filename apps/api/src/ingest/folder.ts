/**
 * `kf ingest <folder>`: which files a folder holds, decided before anything is read or sent, and
 * reading each of them exactly as it was listed.
 *
 * A folder import is not a sync (SAS §8.8, KF-SAS-RQ-021). It runs once, when a person runs it,
 * and admits each file it finds by an act of its own; it watches nothing, removes nothing and
 * records no "folder". What it finds is decided here, purely from the file system, so the rules
 * can be tested without a database:
 *
 *   followed       regular files, in every subfolder down to MAX_FOLDER_DEPTH
 *   left out       anything hidden (a name starting with "."), the operating system's thumbnails
 *                  and folder settings (Thumbs.db, desktop.ini), Office's lock files (~$…), an
 *                  archive tool's __MACOSX, and a drive's $RECYCLE.BIN and System Volume
 *                  Information — counted, never read
 *   never followed a symbolic link, to a file or a folder: a link can lead out of the folder the
 *                  person named, into a home directory or a credentials store; counted as left out
 *   refused        a folder with more than MAX_FOLDER_FILES files is refused whole, before any
 *                  file is read: a folder chosen by mistake looks exactly like this
 *
 * Each file's source path is its path relative to the folder's PARENT, so the folder's own name is
 * kept (`Contracts/2024/offer.pdf` for `kf ingest ./Contracts`). That is what the record keeps as
 * provenance (`source_path` on the act), and what the per-file rules read below the folder.
 *
 * THE FOLDER'S OWN ANCESTORS ARE CHECKED HERE, because the per-file rules cannot see them: a file of
 * `kf ingest vendor/acme` is `acme/offer.pdf` to them, and `vendor/` is exactly what the
 * reference-only rule exists to catch. So every ancestor of the folder — as named, as an absolute
 * path, and as its real path with every link resolved — is put to the reference-only rules and the
 * deny list, and the whole run is refused if any matches, as it would be for one file named there.
 *
 * READ AS LISTED. A file is listed by its device and inode, and read through one handle opened
 * without following a link: a file swapped for a link after the listing, or a folder above it
 * swapped for a link to somewhere else, is refused rather than followed, and the bytes go on to the
 * ingest from that handle, so the path is never opened a second time (`readListedFile`).
 */

import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, readlink, realpath, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { deniedPathRule } from './content-policy.js';
import { referenceOnlyRuleFor } from './plan.js';

/** Files one folder import admits at most; above it the whole run is refused. */
export const MAX_FOLDER_FILES = 1000;

/** Subfolder levels followed below the named folder. */
export const MAX_FOLDER_DEPTH = 32;

/** What a folder holds that is not the person's files; matched against each path segment. */
export function isLeftOut(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    name.startsWith('.') ||
    name.startsWith('~$') ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini' ||
    lower === '__macosx' ||
    lower === '$recycle.bin' ||
    lower === 'system volume information'
  );
}

export interface FolderFile {
  /** Absolute path the bytes are read from. */
  readonly absolutePath: string;
  /** Relative to `base`, in this platform's separators: the path the ingest is given. */
  readonly path: string;
  /** Relative to the folder's parent, with `/` separators: the record's source path. */
  readonly sourcePath: string;
  /** The directory `sourcePath` is relative to. */
  readonly base: string;
  /** The named folder's real path; the file must still be inside it when it is read. */
  readonly realRoot: string;
  /** Which file was listed: it must be the same one when it is read. */
  readonly dev: bigint;
  readonly ino: bigint;
}

export interface FolderListing {
  readonly folders: readonly string[];
  readonly files: readonly FolderFile[];
  /** Hidden and system entries, symbolic links and anything not a regular file, not read. */
  readonly leftOut: number;
}

export class FolderRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FolderRefused';
  }
}

/** Every ancestor of `path`, itself included: `a/b/c` gives `a`, `a/b` and `a/b/c`. */
function ancestors(path: string): string[] {
  const root = isAbsolute(path) ? (/^[\\/]+/.exec(path)?.[0] ?? '') : '';
  const segments = path
    .slice(root.length)
    .split(/[\\/]/)
    .filter((segment) => segment !== '' && segment !== '.');
  return segments.map((_, index) => `${root}${segments.slice(0, index + 1).join(sep)}`);
}

/**
 * Why a folder cannot be imported because of where it is, or undefined. Each ancestor is tested
 * as the rules test one file's path, so `vendor/acme`, `.ssh/backup` or a folder reached through
 * a link into either is refused exactly as `vendor/acme/offer.pdf` or `.ssh/backup/notes.md` is.
 */
export function folderPlaceRefusal(folder: string, paths: readonly string[]): string | undefined {
  for (const path of paths) {
    for (const ancestor of ancestors(path)) {
      const reference = referenceOnlyRuleFor(ancestor);
      if (reference !== undefined) {
        return (
          `refusing to copy ${folder}: it is inside ${ancestor}, and rule ${reference.ruleId} — ` +
          `${reference.reason}. Name its files and re-run with --mode=reference ` +
          '--revision=<document revision>.'
        );
      }
      const denied = deniedPathRule(ancestor);
      if (denied !== undefined) {
        return (
          `refusing ${folder}: it is inside ${ancestor}, and rule ${denied.ruleId} — ` +
          `${denied.reason}`
        );
      }
    }
  }
  return undefined;
}

/** Every file the named folders hold, by the rules above, in a stable (sorted) order. */
export async function listFolders(
  folders: readonly string[],
  cwd: string,
  limits: { readonly maxFiles?: number; readonly maxDepth?: number } = {},
): Promise<FolderListing> {
  const maxFiles = limits.maxFiles ?? MAX_FOLDER_FILES;
  const maxDepth = limits.maxDepth ?? MAX_FOLDER_DEPTH;
  const files: FolderFile[] = [];
  let leftOut = 0;
  const named: string[] = [];
  for (const folder of folders) {
    const root = resolve(cwd, folder);
    const status = await lstat(root);
    if (status.isSymbolicLink()) {
      throw new FolderRefused(`${folder} is a symbolic link; name the folder it points to`);
    }
    if (!status.isDirectory()) throw new FolderRefused(`${folder} is not a folder`);
    if (isLeftOut(basename(root))) {
      throw new FolderRefused(`${folder} is a hidden or system folder; nothing in it is imported`);
    }
    const realRoot = await realpath(root);
    const place = folderPlaceRefusal(folder, [folder, root, realRoot]);
    if (place !== undefined) throw new FolderRefused(place);
    named.push(root);
    const base = dirname(root);
    const walk = async (directory: string, depth: number): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (isLeftOut(entry.name) || entry.isSymbolicLink()) {
          leftOut += 1;
          continue;
        }
        if (entry.isDirectory()) {
          if (depth >= maxDepth) {
            throw new FolderRefused(
              `${relative(cwd, path) || path} is more than ${String(maxDepth)} folders deep; ` +
                'import a folder further down',
            );
          }
          await walk(path, depth + 1);
          continue;
        }
        const listed: BigIntStats | undefined = entry.isFile()
          ? await lstat(path, { bigint: true }).catch(() => undefined)
          : undefined;
        if (listed === undefined || !listed.isFile()) {
          leftOut += 1;
          continue;
        }
        const fromBase = relative(base, path);
        files.push({
          absolutePath: path,
          path: fromBase,
          sourcePath: fromBase.split(sep).join('/'),
          base,
          realRoot,
          dev: listed.dev,
          ino: listed.ino,
        });
        if (files.length > maxFiles) {
          throw new FolderRefused(
            `${folders.join(', ')} holds more than ${String(maxFiles)} files; one folder import ` +
              `takes at most ${String(maxFiles)}. A folder chosen by mistake looks exactly like ` +
              'this one: import a smaller folder, or its subfolders one at a time.',
          );
        }
      }
    };
    await walk(root, 0);
  }
  return { folders: named, files, leftOut };
}

/** Where an open handle really is: the kernel's answer on Linux, else the path resolved now. */
async function realPathOf(fd: number, path: string): Promise<string> {
  try {
    return await readlink(`/proc/self/fd/${String(fd)}`);
  } catch {
    return realpath(path);
  }
}

/**
 * The bytes of a listed file, read through one handle that did not follow a link, only if it is
 * still the regular file that was listed and still inside the folder that was named. Anything else
 * is refused with the file's source path and why; nothing is read from a file that is refused.
 */
export async function readListedFile(file: FolderFile): Promise<Buffer> {
  const changed = (why: string) =>
    new FolderRefused(
      `${file.sourcePath} changed after the folder was listed (${why}); it was not read`,
    );
  // O_NOFOLLOW refuses a link in the last place; O_NONBLOCK keeps a FIFO swapped in from
  // blocking the open. Neither exists on Windows, where the device and inode check still holds.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let handle: FileHandle;
  try {
    handle = await open(file.absolutePath, flags);
  } catch (error: unknown) {
    const code = (error as { code?: unknown }).code;
    if (code === 'ELOOP' || code === 'EMLINK') throw changed('it became a symbolic link');
    if (code === 'ENOENT') throw changed('it was removed');
    throw error;
  }
  try {
    const status = await handle.stat({ bigint: true });
    if (!status.isFile()) throw changed('it is no longer a regular file');
    if (status.dev !== file.dev || status.ino !== file.ino) {
      throw changed('it is no longer the file that was listed: a folder above it may have moved');
    }
    const real = await realPathOf(handle.fd, file.absolutePath);
    if (!real.startsWith(`${file.realRoot}${sep}`))
      throw changed('it is no longer inside the folder');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
