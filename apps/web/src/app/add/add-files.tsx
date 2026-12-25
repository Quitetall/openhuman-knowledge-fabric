'use client';

import { useRef, useState, useSyncExternalStore, type DragEvent, type FormEvent } from 'react';
import { CLASSIFICATION_WORDS } from '../../lib/auth/identity-label';
import { isSystemFile, MAX_ADD_FILE_BYTES, MAX_FOLDER_FILES } from './limits';
import { addOneFile } from './actions';
import { AddResults } from './add-results';
import {
  addButtonLabel,
  isRetryable,
  plainReason,
  type AddOutcome,
  type AddRow,
  type AddRowState,
} from './result';

/** A file as chosen: the bytes, and where it sat in the folder it came from. */
interface Chosen {
  readonly file: File;
  /** Folder-relative (`Contracts/2024/offer.pdf`) for a folder; the file's name otherwise. */
  readonly path: string;
}

/** The attribute that makes a file input pick a folder; not in React's types. */
const FOLDER_INPUT = { webkitdirectory: '', directory: '' } as Record<string, string>;

/** iPhone and iPad (an iPad says it is a Mac, with a touch screen): no folder picking there. */
function canPickFolders(): boolean {
  const { userAgent, maxTouchPoints } = globalThis.navigator;
  return !(
    /iPad|iPhone|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  );
}

/** The device never changes under the page, so there is nothing to subscribe to. */
const unchanging = () => () => undefined;

/** Every file under a dropped entry, stopping once there are more than `limit`. */
async function filesUnder(
  entry: FileSystemEntry,
  limit: number,
  out: Chosen[],
  setAside: { count: number },
): Promise<void> {
  if (out.length > limit) return;
  const path = entry.fullPath.replace(/^\/+/, '');
  if (isSystemFile(path)) {
    setAside.count += 1;
    return;
  }
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    out.push({ file, path });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    // readEntries answers in batches and an empty batch means the end.
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) return;
    for (const child of batch) await filesUnder(child, limit, out, setAside);
  }
}

let nextKey = 0;

/**
 * Choose or drop any number of files, or a whole folder, say who can see them, and add them. Each
 * file is sent on its own (`addOneFile`), one after another, and its row says where it is: waiting,
 * adding, then added, already here, or not added with the reason. A file the server could not be
 * reached for can be sent again with one button; a file that already landed — this run or any
 * earlier one — is answered "already here" by its content, so nothing is added twice.
 */
export function AddFiles({
  choices,
  initial,
}: {
  readonly choices: readonly string[];
  readonly initial: string;
}) {
  const [rows, setRows] = useState<readonly AddRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [over, setOver] = useState(false);
  // Offered on the server's render and wherever folders can be picked; withdrawn on iOS.
  const folders = useSyncExternalStore(unchanging, canPickFolders, () => true);
  const files = useRef(new Map<string, File>());
  const form = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const waiting = rows.filter((row) => row.state.status === 'waiting');
  const retryable = rows.filter((row) => isRetryable(row.state));

  /** Put chosen files on the list, setting aside system files and refusing an oversized pick. */
  const take = (chosen: readonly Chosen[], setAside: number) => {
    const onList = new Set(
      rows
        .filter((row) => row.state.status === 'waiting')
        .map((row) => `${row.path}\u0000${String(row.sizeBytes)}`),
    );
    const fresh = chosen.filter(
      ({ file, path }) => !onList.has(`${path}\u0000${String(file.size)}`),
    );
    if (waiting.length + fresh.length > MAX_FOLDER_FILES) {
      setNotice(
        `That is ${(waiting.length + fresh.length).toLocaleString('en-GB')} files. Up to ` +
          `${MAX_FOLDER_FILES.toLocaleString('en-GB')} can be added at a time: choose a smaller ` +
          'folder, or add it in parts.',
      );
      return;
    }
    const added: AddRow[] = fresh.map(({ file, path }) => {
      const key = `file-${String((nextKey += 1))}`;
      files.current.set(key, file);
      return { key, path, sizeBytes: file.size, state: { status: 'waiting', name: file.name } };
    });
    setRows((current) => [...current, ...added]);
    setNotice(
      setAside === 0
        ? undefined
        : `${setAside.toLocaleString('en-GB')} hidden or system ${setAside === 1 ? 'item was' : 'items were'} left out (such as thumbnails, folder settings and lock files).`,
    );
  };

  const takeList = (list: FileList | null, fromFolder: boolean) => {
    if (list === null) return;
    let setAside = 0;
    const chosen: Chosen[] = [];
    for (const file of Array.from(list)) {
      const relative = file.webkitRelativePath;
      const path = fromFolder && relative !== '' ? relative : file.name;
      if (fromFolder && isSystemFile(path)) {
        setAside += 1;
        continue;
      }
      chosen.push({ file, path });
    }
    take(chosen, setAside);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    if (busy) return;
    // The entries must be taken while the event is live; the list empties once it returns.
    const entries = Array.from(event.dataTransfer.items)
      .map((item) => (item.kind === 'file' ? item.webkitGetAsEntry() : null))
      .filter((entry): entry is FileSystemEntry => entry !== null);
    if (entries.length === 0 || !entries.some((entry) => entry.isDirectory)) {
      takeList(event.dataTransfer.files, false);
      return;
    }
    const chosen: Chosen[] = [];
    const setAside = { count: 0 };
    void (async () => {
      try {
        for (const entry of entries) {
          await filesUnder(entry, MAX_FOLDER_FILES, chosen, setAside);
        }
      } catch {
        setNotice('That folder couldn’t be read. Try Choose a folder instead.');
        return;
      }
      take(chosen, setAside.count);
    })();
  };

  const settle = (key: string, state: AddRowState) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, state } : row)));

  /** Send each of these rows in turn; each answer lands on its row as it comes. */
  const send = async (keys: readonly string[]) => {
    if (keys.length === 0 || busy || form.current === null) return;
    const fields = new FormData(form.current);
    setBusy(true);
    setNotice(undefined);
    const byKey = new Map(rows.map((row) => [row.key, row]));
    for (const key of keys) {
      const row = byKey.get(key);
      const file = files.current.get(key);
      if (row === undefined || file === undefined) continue;
      const refuse = (code: string): AddOutcome => ({
        status: 'refused',
        name: file.name,
        code,
        reason: plainReason(code),
      });
      // Refused here, with nothing sent, where the server would refuse it anyway: the request
      // could not carry a file over the limit, and an empty file is not a record.
      if (file.size === 0) {
        settle(key, refuse('empty_file'));
        continue;
      }
      if (file.size > MAX_ADD_FILE_BYTES) {
        settle(key, refuse('file_too_large'));
        continue;
      }
      settle(key, { status: 'adding', name: file.name });
      const one = new FormData();
      one.set('file', file);
      one.set('classification', String(fields.get('classification') ?? ''));
      one.set('note', String(fields.get('note') ?? ''));
      if (row.path !== file.name) one.set('sourcePath', row.path);
      let outcome: AddOutcome;
      try {
        outcome = await addOneFile(one);
      } catch {
        outcome = refuse('unavailable');
      }
      settle(key, outcome);
    }
    setBusy(false);
    if (fileInput.current !== null) fileInput.current.value = '';
    if (folderInput.current !== null) folderInput.current.value = '';
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void send(waiting.map((row) => row.key));
  };

  const retry = () => {
    const keys = retryable.map((row) => row.key);
    setRows((current) =>
      current.map((row) =>
        keys.includes(row.key)
          ? { ...row, state: { status: 'waiting', name: row.state.name } }
          : row,
      ),
    );
    void send(keys);
  };

  const finished = rows.length > 0 && waiting.length === 0 && !busy;

  return (
    <div className="kf-add">
      <form ref={form} onSubmit={onSubmit} className="kf-add-form">
        <div
          className={`kf-dropzone${over ? ' kf-dropzone-over' : ''}`}
          data-dropzone=""
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <span className="kf-dropzone-title">Drop files or a folder here</span>
          <span className="kf-muted">or</span>
          <span
            style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', justifyContent: 'center' }}
          >
            <label className="kf-button">
              Choose files
              <input
                ref={fileInput}
                type="file"
                name="files"
                multiple
                className="kf-sr-only"
                disabled={busy}
                onChange={(event) => takeList(event.currentTarget.files, false)}
              />
            </label>
            {folders ? (
              <label className="kf-button" data-folder-picker="">
                Choose a folder
                <input
                  ref={folderInput}
                  type="file"
                  name="folder"
                  multiple
                  {...FOLDER_INPUT}
                  className="kf-sr-only"
                  disabled={busy}
                  onChange={(event) => takeList(event.currentTarget.files, true)}
                />
              </label>
            ) : null}
          </span>
        </div>
        <p className="kf-muted" data-add-limits="" style={{ margin: 0 }}>
          Up to 10 MB a file, and up to {MAX_FOLDER_FILES.toLocaleString('en-GB')} files at a time.
          Hidden and system files in a folder are left out. On an iPhone or iPad a folder can’t be
          chosen: tap Choose files and select several files at once in Files.
        </p>
        {notice === undefined ? null : (
          <p role="status" className="kf-status kf-status-neutral" data-add-notice="">
            {notice}
          </p>
        )}
        {rows.length === 0 ? <p className="kf-muted">No files chosen yet.</p> : null}
        <label>
          <span>Who can see these files</span>
          <select name="classification" defaultValue={initial} className="kf-control">
            {choices.map((choice) => (
              <option key={choice} value={choice}>
                {CLASSIFICATION_WORDS[choice] ?? choice}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Note (optional)</span>
          <textarea
            name="note"
            rows={2}
            maxLength={2000}
            className="kf-control"
            placeholder="Why these files matter, or where they came from"
          />
        </label>
        <button
          type="submit"
          className="kf-button kf-button-primary kf-button-large"
          disabled={waiting.length === 0 || busy}
          aria-busy={busy}
        >
          {busy ? 'Adding…' : addButtonLabel(waiting.length)}
        </button>
        {retryable.length > 0 && !busy ? (
          <button type="button" className="kf-button" onClick={retry} data-add-retry="">
            Try {retryable.length === 1 ? 'that file' : `those ${retryable.length} files`} again
          </button>
        ) : null}
        {finished ? (
          <button
            type="button"
            className="kf-link-button"
            onClick={() => {
              setRows([]);
              files.current.clear();
              setNotice(undefined);
            }}
          >
            Clear the list
          </button>
        ) : null}
      </form>
      <AddResults
        rows={rows}
        {...(busy
          ? {}
          : { onRemove: (key: string) => setRows((r) => r.filter((x) => x.key !== key)) })}
      />
    </div>
  );
}
