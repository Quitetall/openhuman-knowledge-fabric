'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { act, ApiError } from '../../lib/api';
import { postWork, WORK_LIST_KEY, type WorkPostOutcome } from '../../lib/api/work';
import { webCaller } from '../../lib/session';
import {
  assignLine,
  closeLine,
  isCloseResolution,
  noteLine,
  postedLines,
  postSummary,
  reopenLine,
  type Built,
} from './post-lines';
import {
  QUICK_ADD_START,
  type ItemGestureState,
  type NewListState,
  type QuickAddState,
} from './state';
import { itemNumber } from './work-model';

/**
 * The work pages' gestures. Each is one API call: a new list is `create_work_list` through the
 * generic act route; everything else is lines of the post grammar sent to
 * `POST /work-lists/:key/post`, so the API parses and applies them exactly as it does for the CLI
 * and an agent. A refusal comes back as the API's sentence, never swallowed; nothing is retried.
 */

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

async function post(path: string, key: string, text: string): Promise<WorkPostOutcome | string> {
  try {
    return await postWork(await webCaller(path), key, text);
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) return error.message;
    throw error;
  }
}

/**
 * The board's quick-add box: the whole text in one post. The lines done leave the box; the lines
 * refused stay, with the reason beside each; and the board below is redrawn with what changed.
 */
export async function postToList(previous: QuickAddState, form: FormData): Promise<QuickAddState> {
  const seq = previous.seq + 1;
  const key = field(form, 'key');
  // A browser sends a text box's line breaks as CRLF (HTML form submission); the API gets lines.
  const text = field(form, 'text').replace(/\r\n?/g, '\n');
  if (!WORK_LIST_KEY.test(key)) {
    return { ...QUICK_ADD_START, seq, remaining: text, refused: 'This page names no work list.' };
  }
  if (text.trim() === '') {
    return {
      ...QUICK_ADD_START,
      seq,
      refused: `Write a line first: a new item’s title, or ${key}-1 and what to do with it.`,
    };
  }
  const outcome = await post(`/work/${key}`, key, text);
  if (typeof outcome === 'string') {
    return { ...QUICK_ADD_START, seq, remaining: text, refused: outcome };
  }
  const { lines, remaining } = postedLines(text, outcome);
  if (lines.some((line) => line.ok)) refresh();
  return { seq, remaining, lines, summary: postSummary(outcome), refused: null };
}

/** The fields an item page's forms send, kept so a refusal does not cost the person their words. */
const ITEM_FIELDS = ['resolution', 'evidence', 'duplicateOf', 'reason', 'note', 'name'] as const;

/** What each gesture says on the item page once done (`?done=`): a code, never free text. */
export type ItemDone = 'closed' | 'reopened' | 'noted' | 'assigned';

/**
 * One small form on an item page: Close, Reopen, Note or Assign, written as one line of the
 * grammar and posted. Done, it returns to the item, which shows its new state and history; refused,
 * the form keeps what was typed and shows the API's sentence.
 */
export async function itemGesture(
  previous: ItemGestureState,
  form: FormData,
): Promise<ItemGestureState> {
  const seq = previous.seq + 1;
  const values: Record<string, string> = {};
  for (const name of ITEM_FIELDS) {
    const value = form.get(name);
    if (typeof value === 'string') values[name] = value;
  }
  const key = field(form, 'key');
  const number = itemNumber(field(form, 'number'));
  if (!WORK_LIST_KEY.test(key) || number === undefined) {
    return { seq, refused: 'This page names no work item.', values };
  }
  const ref = `${key}-${String(number)}`;
  let built: Built;
  let done: ItemDone;
  switch (field(form, 'kind')) {
    case 'close': {
      const resolution = values['resolution'];
      built = isCloseResolution(resolution)
        ? closeLine(ref, key, {
            resolution,
            evidence: values['evidence'] ?? '',
            duplicateOf: values['duplicateOf'] ?? '',
            reason: values['reason'] ?? '',
          })
        : { ok: false, message: 'Choose how it was closed.' };
      done = 'closed';
      break;
    }
    case 'reopen':
      built = reopenLine(ref, values['reason'] ?? '');
      done = 'reopened';
      break;
    case 'note':
      built = noteLine(ref, values['note'] ?? '');
      done = 'noted';
      break;
    case 'assign':
      built = assignLine(ref, field(form, 'to') === 'me' ? 'me' : (values['name'] ?? ''));
      done = 'assigned';
      break;
    default:
      return { seq, refused: 'This page cannot do that.', values };
  }
  if (!built.ok) return { seq, refused: built.message, values };
  const path = `/work/${key}/${String(number)}`;
  const outcome = await post(path, key, built.line);
  if (typeof outcome === 'string') return { seq, refused: outcome, values };
  const result = outcome.results[0];
  if (result === undefined) {
    return { seq, refused: 'The list gave no answer for that; nothing was changed.', values };
  }
  if (!result.ok) {
    return { seq, refused: result.error ?? 'That was not applied.', values };
  }
  redirect(`${path}?done=${done}`);
}

/**
 * The New list form: `create_work_list`, as the person's own act. A created list opens on its
 * board, ready for its first items; a refusal (a key already used, a title missing) keeps the form.
 */
export async function createList(previous: NewListState, form: FormData): Promise<NewListState> {
  const key = field(form, 'key').trim().toUpperCase();
  const title = field(form, 'title').trim();
  const restricted = form.get('restricted') === 'on';
  const values: Record<string, string> = {
    key,
    title,
    ...(restricted ? { restricted: 'on' } : {}),
  };
  const back = (refused: string): NewListState => ({
    seq: previous.seq + 1,
    refused,
    values,
    gestureId: previous.gestureId,
  });
  if (!WORK_LIST_KEY.test(key)) {
    return back('A key is 2 to 10 letters or digits and starts with a letter, such as SOMA.');
  }
  if (title.length === 0) return back('Give the list a title.');
  try {
    await act(
      'create_work_list',
      {
        targetIds: [],
        payload: { key, title, ...(restricted ? { classification: 'restricted' } : {}) },
        idempotencyKey: `web-create-work-list-${previous.gestureId}`,
      },
      await webCaller('/work'),
    );
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) return back(error.message);
    throw error;
  }
  redirect(`/work/${key}?created=1`);
}
