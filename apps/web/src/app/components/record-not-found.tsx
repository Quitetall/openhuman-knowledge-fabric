import { StatusPage } from './status-page';

/**
 * What a record page shows for an id that is malformed, unknown, or not this person's to see.
 * One sentence for all three, as the API answers all three alike (lib/record-read.ts).
 */
export function RecordNotFound() {
  return (
    <StatusPage
      title="Record not found"
      sentence="That record doesn’t exist or you can’t see it."
    />
  );
}
