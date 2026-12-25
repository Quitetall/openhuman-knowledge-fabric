'use client';

import { useState } from 'react';
import { PendingButton } from '../../../components/pending-button';
import { RecordPicker, type FindOutcome, type FoundRecord } from '../record-picker';

/**
 * Assign a person an approved pack (ADR 0038 decision 6; SAS §24A): the person and their contact,
 * each found by name and picked. Shown only where the API said this reader may assign it; the act
 * decides everything else, and its answer comes back to the page in words.
 */
export function AssignForm({
  packId,
  gestureId,
  action,
  findPeople,
}: {
  readonly packId: string;
  readonly gestureId: string;
  readonly action: (form: FormData) => Promise<void>;
  readonly findPeople: (text: string) => Promise<FindOutcome>;
}) {
  const [person, setPerson] = useState<FoundRecord | null>(null);
  const [contact, setContact] = useState<FoundRecord | null>(null);
  return (
    <form action={action} className="kf-record-gestures" data-gesture="assign">
      <input type="hidden" name="packId" value={packId} />
      <input type="hidden" name="gestureId" value={gestureId} />
      <input type="hidden" name="personId" value={person?.id ?? ''} />
      <input type="hidden" name="contactId" value={contact?.id ?? ''} />
      <div data-assign-person>
        <p>
          Who qualifies: <strong>{person === null ? 'nobody chosen yet' : person.title}</strong>
        </p>
        <RecordPicker
          label="Find the person"
          action="Choose"
          exclude={person === null ? [] : [person.id]}
          find={findPeople}
          onPick={setPerson}
        />
      </div>
      <div data-assign-contact>
        <p>
          Their contact, who credits what they offer:{' '}
          <strong>{contact === null ? 'nobody chosen yet' : contact.title}</strong>
        </p>
        <RecordPicker
          label="Find their contact"
          action="Choose"
          exclude={contact === null ? [] : [contact.id]}
          find={findPeople}
          onPick={setContact}
        />
      </div>
      <p>
        <PendingButton pendingLabel="Assigning…">Assign this pack</PendingButton>
      </p>
    </form>
  );
}
