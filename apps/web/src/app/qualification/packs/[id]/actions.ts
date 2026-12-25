'use server';

import { redirect } from 'next/navigation';
import { act, ApiError, getSearchResults } from '../../../../lib/api';
import { webCaller } from '../../../../lib/session';
import { inWords } from '../../../start-here/refusal';
import type { FindOutcome } from '../record-picker';

/**
 * The gestures on a qualification pack's review page (ADR 0038 decisions 3, 6 and 13; SAS §24A).
 *
 * Approving a qualification pack: one
 * `approve_qualification_pack` act through `POST /actions/:actionType`, as the signed-in person.
 * The dispatcher and the database decide it — the act grant, the pack being a draft, the document
 * validated again, and that the person approving did not draft the revision (KF-SAS-RQ-047,
 * `KF-QUAL-005`) — and a refusal comes back to the page in words. The page offers this only where
 * the API said this reader may approve; nothing here re-decides that, and nothing here can make
 * an act the API would refuse.
 *
 * Assigning a person an approved pack: one `assign_qualification` act naming the pack, the person
 * and their contact, each picked by name from the reader's own search of people. The record it
 * opens is the person's Start Here; their contact credits what they offer.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GESTURE = /^[A-Za-z0-9-]{8,48}$/;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function back(packId: string, outcome: { done: string } | { refused: string }): never {
  redirect(`/qualification/packs/${packId}?${new URLSearchParams(outcome).toString()}`);
}

export async function approvePack(form: FormData): Promise<void> {
  const packId = text(form, 'packId').toLowerCase();
  if (!UUID.test(packId)) redirect('/qualification/packs');
  const gesture = text(form, 'gestureId');
  if (!GESTURE.test(gesture)) back(packId, { refused: 'This form has expired; reload it.' });
  const caller = await webCaller(`/qualification/packs/${packId}`);
  try {
    await act(
      'approve_qualification_pack',
      { targetIds: [packId], idempotencyKey: `web-approve-pack-${gesture}` },
      caller,
    );
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) {
      // The dispatcher's declared map answers this one first, in its own terms (the act's name);
      // the page says what it means.
      const words =
        error.code === 'separation_of_duty'
          ? 'You drafted this pack, so you do not approve it: another person with the authority to approve packs does.'
          : inWords(error.message);
      back(packId, { refused: `Not approved. ${words}` });
    }
    throw error;
  }
  back(packId, { done: 'Approved. People can now be assigned this pack.' });
}

/** How many people one search offers to pick from. */
const PEOPLE = 8;

export async function findPeople(text: string): Promise<FindOutcome> {
  const query = typeof text === 'string' ? text.trim().slice(0, 200) : '';
  if (query === '') return { status: 'found', records: [] };
  const caller = await webCaller('/qualification/packs');
  try {
    const hits = (
      await getSearchResults(caller, { text: query, objectTypes: ['person'], limit: PEOPLE })
    ).ranked.hits.slice(0, PEOPLE);
    return {
      status: 'found',
      records: hits.map((hit) => ({
        id: hit.objectId,
        title: hit.title,
        kind: hit.objectType,
        state: hit.lifecycleState,
        revision: '',
      })),
    };
  } catch (error: unknown) {
    if (error instanceof ApiError) return { status: 'failed' };
    throw error;
  }
}

export async function assignPack(form: FormData): Promise<void> {
  const packId = text(form, 'packId').toLowerCase();
  if (!UUID.test(packId)) redirect('/qualification/packs');
  const gesture = text(form, 'gestureId');
  if (!GESTURE.test(gesture)) back(packId, { refused: 'This form has expired; reload it.' });
  const personId = text(form, 'personId').toLowerCase();
  const contactId = text(form, 'contactId').toLowerCase();
  if (!UUID.test(personId)) back(packId, { refused: 'Choose the person who is to qualify.' });
  if (!UUID.test(contactId)) back(packId, { refused: 'Choose who is their contact.' });
  const caller = await webCaller(`/qualification/packs/${packId}`);
  try {
    await act(
      'assign_qualification',
      {
        targetIds: [],
        payload: { pack_id: packId, person_id: personId, contact_person_id: contactId },
        idempotencyKey: `web-assign-pack-${gesture}`,
      },
      caller,
    );
  } catch (error: unknown) {
    if (error instanceof ApiError && error.isRefusal) {
      back(packId, { refused: `Not assigned. ${inWords(error.message)}` });
    }
    throw error;
  }
  back(packId, {
    done: 'Assigned. It is on their Start Here now, and their contact credits what they offer.',
  });
}
