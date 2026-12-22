/**
 * One way to write an instant for a reader: "22 Dec 2026, 06:08", in the reader's own locale and
 * time zone (SAS §24B, "It reads as a document").
 *
 * A page is rendered on the server, which knows neither the reader's locale nor their zone. So
 * the server writes the instant in UTC and says so ("22 Dec 2026, 06:08 UTC"), and the reader's
 * browser rewrites it in their own locale and zone once it runs (`<DateTime>`,
 * app/components/date-time.tsx). The exact instant stays in `<time dateTime>` either way, so
 * rounding to the minute loses nothing a program or an auditor needs.
 *
 * `formatInstant` (@kf/ui) writes UTC to the millisecond, because two governed events can share a
 * second and a quoted local time is ambiguous. That reasoning still holds where an instant is
 * evidence; the record page keeps the exact string under Technical details and in the `dateTime`
 * attribute, and uses this form only where a person reads.
 */

const PARTS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

/** An ISO 8601 instant with a time and an offset, as the API and PostgreSQL's JSON write one. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;

export interface DateTimeSetting {
  /** A BCP 47 locale; absent means the runtime's own (the reader's, in a browser). */
  readonly locale?: string | undefined;
  /** An IANA time zone; absent means the runtime's own. */
  readonly timeZone?: string | undefined;
}

/** Whether `value` is an instant this module writes, rather than text that happens to hold one. */
export function isInstant(value: string): boolean {
  return ISO_INSTANT.test(value) && !Number.isNaN(new Date(value).getTime());
}

/**
 * "22 Dec 2026, 06:08" for en-GB in UTC; the reader's own form elsewhere ("Dec 22, 2026, 06:08 AM"
 * in en-US). A value that is not an instant comes back unchanged rather than as "Invalid Date".
 */
export function formatDateTime(iso: string, setting: DateTimeSetting = {}): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(setting.locale, {
    ...PARTS,
    ...(setting.timeZone === undefined ? {} : { timeZone: setting.timeZone }),
  }).format(date);
}

/** What the server writes before the reader's browser runs: unambiguous, and labelled as UTC. */
export function formatDateTimeUtc(iso: string): string {
  if (Number.isNaN(new Date(iso).getTime())) return iso;
  return `${formatDateTime(iso, { locale: 'en-GB', timeZone: 'UTC' })} UTC`;
}
