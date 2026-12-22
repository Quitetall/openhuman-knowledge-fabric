import type { ResultLine } from './post-lines';

/**
 * What the work pages' forms show after a submission. Each form is keyed by `seq`, which every
 * submission advances, so the form is drawn afresh with the values the state carries: a refused
 * gesture keeps what the person typed, a done one clears it. Without script the same state comes
 * back in the page the server renders after the post.
 */

/** The board's quick-add box: one result per line, and the lines not yet done back in the box. */
export interface QuickAddState {
  readonly seq: number;
  readonly remaining: string;
  readonly lines: readonly ResultLine[];
  readonly summary: string | null;
  /** The whole post was refused (no such list, too long, the API unavailable to this person). */
  readonly refused: string | null;
}

export const QUICK_ADD_START: QuickAddState = {
  seq: 0,
  remaining: '',
  lines: [],
  summary: null,
  refused: null,
};

/** One small form on an item page. A done gesture redirects; only a refusal comes back here. */
export interface ItemGestureState {
  readonly seq: number;
  readonly refused: string | null;
  /** What the person typed, by field name, so a refusal does not cost them their words. */
  readonly values: Readonly<Record<string, string>>;
}

export const ITEM_GESTURE_START: ItemGestureState = { seq: 0, refused: null, values: {} };

/** The New list form. A created list redirects to its board; a refusal keeps the fields. */
export interface NewListState {
  readonly seq: number;
  readonly refused: string | null;
  readonly values: Readonly<Record<string, string>>;
  /** Changes only after a list is created, so a retry of a refused one is the same gesture. */
  readonly gestureId: string;
}
