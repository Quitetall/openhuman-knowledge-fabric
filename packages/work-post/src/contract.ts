/**
 * The work-items HTTP contract, as types: what the API answers and every surface reads (the CLI,
 * the MCP tools and the web pages). Times are ISO-8601 UTC strings; items are named `KEY-N`.
 * A person the caller cannot see is null, shown as "Someone".
 */

import type { Category } from './parse.js';

export type WorkItemState = 'open' | 'closed';
export type WorkItemResolution = 'fixed' | 'duplicate' | 'withdrawn' | 'wont_fix';

export interface WorkPerson {
  readonly id: string;
  readonly name: string;
}

/** GET /work-lists */
export interface WorkListSummary {
  readonly key: string;
  readonly title: string;
  readonly classification: string;
  readonly open: number;
  readonly closed: number;
  readonly independentClose: readonly Category[];
  readonly changedAt: string;
}

export interface WorkListsResponse {
  readonly lists: readonly WorkListSummary[];
}

/** One row of GET /work-lists/:key/items */
export interface WorkItemRow {
  readonly ref: string;
  readonly number: number;
  readonly title: string;
  readonly category: Category;
  readonly state: WorkItemState;
  readonly resolution: WorkItemResolution | null;
  readonly location: string | null;
  readonly assignee: WorkPerson | null;
  readonly filedBy: WorkPerson | null;
  readonly changedAt: string;
  /** One sentence, at most 140 characters. */
  readonly lastChange: string;
}

export interface WorkItemsResponse {
  readonly list: { readonly key: string; readonly title: string };
  /** Pass back as changedSince to see only what changed after this answer. */
  readonly cursor: string;
  readonly items: readonly WorkItemRow[];
}

/**
 * The latest act on an item that carries text a reader needs (a note, a reopen reason, a withdraw
 * reason or close evidence), as the history says it without its actor: "noted: Rev B unchanged",
 * "reopened it: wrong pin".
 */
export interface WorkItemLatest {
  readonly at: string;
  readonly actor: WorkPerson | null;
  readonly text: string;
}

/**
 * One row of GET /work-lists/:key/items?full=1: the row, and what reading the item would add, so
 * a verifier reads every item in one request. `latest` on an open item is its latest act with
 * text; on a closed item, a note made since the close (the close itself is `closingEvidence`).
 */
export interface WorkItemFullRow extends WorkItemRow {
  readonly evidence: string | null;
  readonly closingEvidence: string | null;
  /** A withdrawal's reason. */
  readonly closingReason: string | null;
  readonly duplicateOf: string | null;
  readonly closedBy: WorkPerson | null;
  readonly latest: WorkItemLatest | null;
}

export interface WorkItemsFullResponse extends Omit<WorkItemsResponse, 'items'> {
  readonly items: readonly WorkItemFullRow[];
}

export interface WorkItemHistoryEntry {
  readonly at: string;
  readonly actor: WorkPerson | null;
  readonly act: string;
  readonly sentence: string;
}

/** GET /work-items/:ref */
export interface WorkItemDetail {
  readonly ref: string;
  readonly list: { readonly key: string; readonly title: string };
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly category: Category;
  readonly state: WorkItemState;
  readonly resolution: WorkItemResolution | null;
  readonly location: string | null;
  readonly evidence: string | null;
  readonly closingEvidence: string | null;
  readonly closingReason: string | null;
  readonly duplicateOf: string | null;
  readonly assignee: WorkPerson | null;
  readonly filedBy: WorkPerson | null;
  readonly closedBy: WorkPerson | null;
  readonly closedAt: string | null;
  readonly createdAt: string;
  readonly changedAt: string;
  /** Oldest first. */
  readonly history: readonly WorkItemHistoryEntry[];
  readonly canClose: boolean;
  readonly closeBlockedReason: string | null;
}

/** POST /work-lists/:key/post */
export type PostLineResult =
  | {
      readonly line: number;
      readonly ok: true;
      readonly ref: string;
      readonly summary: string;
      /**
       * What the line asked for and did not get, while the rest applied: an `@name` that matched
       * nobody or several people (`not assigned: nobody called @E1`). Empty when none.
       */
      readonly warnings: readonly string[];
    }
  | { readonly line: number; readonly ok: false; readonly error: string };

export interface PostResponse {
  readonly results: readonly PostLineResult[];
  readonly opened: number;
  readonly updated: number;
  readonly closed: number;
  readonly reopened: number;
  readonly failed: number;
  /**
   * The list after the post, in one line, so nobody reads the list again to see where it
   * stands: `SOMA: 12 open (A 4 · B 6 · C 2) · 3 closed` (`formatListStatus`).
   */
  readonly listStatus: string;
}

/** What `listStatus` says: a list's open items by category, and how many are closed. */
export interface WorkListCounts {
  readonly key: string;
  readonly open: Readonly<Record<Category, number>>;
  readonly closed: number;
}

/** GET /work-lists/:key/report?format=json — the data the markdown report is written from. */
export interface WorkListReport {
  readonly list: { readonly key: string; readonly title: string };
  readonly at: string;
  readonly open: {
    readonly total: number;
    readonly byCategory: Readonly<Record<Category, number>>;
  };
  readonly closed: {
    readonly total: number;
    readonly byResolution: Readonly<Record<WorkItemResolution, number>>;
  };
  /** Category A, B, C, then number. */
  readonly openItems: readonly {
    readonly ref: string;
    readonly category: Category;
    readonly title: string;
    readonly location: string | null;
    readonly assignee: WorkPerson | null;
    readonly evidence: string | null;
    /** Null when no act carried text. */
    readonly latest: WorkItemLatest | null;
  }[];
  /** Fixed and won't fix, by number. */
  readonly closedItems: readonly {
    readonly ref: string;
    readonly category: Category;
    readonly title: string;
    readonly resolution: 'fixed' | 'wont_fix';
    readonly closedBy: WorkPerson | null;
    readonly closingEvidence: string | null;
  }[];
  /**
   * Each duplicate, and where its chain of duplicates ends: the item that stands for the defect.
   * A defect left with no open item shows here: a root closed (`root.state` closed) or a loop.
   */
  readonly duplicates: readonly {
    readonly ref: string;
    readonly duplicateOf: string | null;
    /**
     * The items followed after `duplicateOf`, to the root or back round a loop: `[]` when
     * `duplicateOf` is the root; `['SOMA-12']` when `duplicateOf` is itself a duplicate of SOMA-12.
     */
    readonly chain: readonly string[];
    /** The root and how it stands; null for a loop, or a chain that leaves what this reader sees. */
    readonly root: {
      readonly ref: string;
      readonly state: WorkItemState;
      readonly resolution: WorkItemResolution | null;
    } | null;
    /** The duplicates loop back on themselves, so none of them is open. */
    readonly loop: boolean;
  }[];
  readonly withdrawn: readonly { readonly ref: string; readonly reason: string | null }[];
}
