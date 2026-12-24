/**
 * `kf ingest <folder>`: which files a folder holds, decided before anything is read or sent.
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
 * provenance (`source_path` on the act) and what the reference-only rules and the deny list read.
 */

import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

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
        if (!entry.isFile()) {
          leftOut += 1;
          continue;
        }
        const fromBase = relative(base, path);
        files.push({
          absolutePath: path,
          path: fromBase,
          sourcePath: fromBase.split(sep).join('/'),
          base,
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
    if (isLeftOut(basename(root))) {
      throw new FolderRefused(`${folder} is a hidden or system folder; nothing in it is imported`);
    }
    await walk(root, 0);
  }
  return { folders: named, files, leftOut };
}
