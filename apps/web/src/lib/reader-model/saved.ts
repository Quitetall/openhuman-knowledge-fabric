/**
 * The model this device answers with (ADR 0046 decision 5): one choice per browser, kept in its own
 * storage and nowhere else. It names an address on this computer and a model; it holds no question,
 * no answer and no record. A phone, or a computer without a model, simply has none.
 *
 * Read back defensively: what storage holds is checked as the server checks it, so a value edited
 * by hand to point anywhere but this computer is treated as no choice at all.
 */

import { useSyncExternalStore } from 'react';
import { isReaderModelOrigin, readerModelName, type ReaderServerKind } from '@kf/agent/loopback';

export const READER_MODEL_KEY = 'kf.readerModel.v1';

export interface SavedReaderModel {
  /** The model server's origin on this computer, e.g. `http://127.0.0.1:11434`. */
  readonly origin: string;
  /** The model's name as that server lists it, e.g. `llama3.2:3b`. */
  readonly model: string;
  /** Which app serves it, when it was found by looking; `other` when typed in. */
  readonly kind: ReaderServerKind;
  readonly savedAt: string;
}

const KINDS: ReadonlySet<string> = new Set(['ollama', 'lm_studio', 'other']);
const CHANGED = 'kf-reader-model-changed';

function parse(raw: string | null): SavedReaderModel | undefined {
  if (raw === null) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<SavedReaderModel> | null;
    if (
      typeof value?.origin !== 'string' ||
      !isReaderModelOrigin(value.origin) ||
      typeof value.model !== 'string' ||
      readerModelName(value.model) === undefined ||
      typeof value.kind !== 'string' ||
      !KINDS.has(value.kind)
    ) {
      return undefined;
    }
    return {
      origin: value.origin,
      model: value.model,
      kind: value.kind,
      savedAt: typeof value.savedAt === 'string' ? value.savedAt : '',
    };
  } catch {
    return undefined;
  }
}

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    // Storage refused (a locked-down profile): this device then has no saved model.
    return undefined;
  }
}

export function savedReaderModel(): SavedReaderModel | undefined {
  return parse(storage()?.getItem(READER_MODEL_KEY) ?? null);
}

export function saveReaderModel(choice: Omit<SavedReaderModel, 'savedAt'>): SavedReaderModel {
  const saved: SavedReaderModel = { ...choice, savedAt: new Date().toISOString() };
  if (parse(JSON.stringify(saved)) === undefined) {
    throw new Error('That is not a model on this computer.');
  }
  storage()?.setItem(READER_MODEL_KEY, JSON.stringify(saved));
  window.dispatchEvent(new Event(CHANGED));
  return saved;
}

export function forgetReaderModel(): void {
  storage()?.removeItem(READER_MODEL_KEY);
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/**
 * The saved model, kept current as it changes (in this tab or another). `null` while rendering on
 * the server and before the page hydrates, so server and first client render agree.
 */
export function useSavedReaderModel(): SavedReaderModel | undefined | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => storage()?.getItem(READER_MODEL_KEY) ?? '',
    () => null,
  );
  if (raw === null) return null;
  return parse(raw === '' ? null : raw);
}
