/**
 * `@name` in a post, resolved against the people the caller can see in the organization
 * (work-items contract): `@me` is the caller; otherwise an exact username, then an exact display
 * name, then a unique prefix of either. Ambiguous or unknown is not a match, with the candidates;
 * nothing is guessed. The post decides what that costs a line: a new item is filed unassigned
 * with the short `reason` as a warning, and an update line that does nothing else is refused with
 * the full `message`. Pure — the people are read once per post, under the caller's bind.
 *
 * A person has no username column. Their username is the local part of their email
 * (`pbesson@…` is `@pbesson`), the one handle the record keeps; a person without an email is
 * named by their display name. Matching ignores case, accents, and the difference between a
 * space, a dot, a hyphen and an underscore, because an `@name` cannot hold a space:
 * `@pauline.besson` is Pauline Besson, and so is `@Pauline_Besson`, and so is `@Pauline Besson`,
 * which the parser reads as one name of two words.
 */

export interface KnownPerson {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
}

export type Resolution =
  | { readonly ok: true; readonly id: string; readonly name: string }
  | {
      readonly ok: false;
      /** A sentence that refuses a line. */
      readonly message: string;
      /** The same, as a clause a warning carries: `nobody called @E1`. */
      readonly reason: string;
    };

/** `Sébastien  Bonnefoy` → `sebastien.bonnefoy`. */
export function normalizeName(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s._-]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
}

function usernameOf(person: KnownPerson): string | undefined {
  const at = person.email?.indexOf('@') ?? -1;
  if (person.email === null || at <= 0) return undefined;
  const local = normalizeName(person.email.slice(0, at));
  return local === '' ? undefined : local;
}

/** What to type to name this person: `@pbesson`, or `@pauline.besson` without an email. */
export function handleOf(person: KnownPerson): string {
  return `@${usernameOf(person) ?? normalizeName(person.name)}`;
}

const SHOWN_CANDIDATES = 5;

function ambiguous(raw: string, matches: readonly KnownPerson[]): Resolution {
  const shown = matches
    .slice(0, SHOWN_CANDIDATES)
    .map((person) => `${person.name} (${handleOf(person)})`);
  const more =
    matches.length > SHOWN_CANDIDATES
      ? ` and ${String(matches.length - SHOWN_CANDIDATES)} more`
      : '';
  const reason = `@${raw} matches ${String(matches.length)} people: ${shown.join(', ')}${more}`;
  return { ok: false, message: `${reason}. Write more of the name.`, reason };
}

function one(raw: string, matches: readonly KnownPerson[]): Resolution | undefined {
  if (matches.length === 0) return undefined;
  if (matches.length > 1) return ambiguous(raw, matches);
  return { ok: true, id: matches[0]!.id, name: matches[0]!.name };
}

export function resolvePerson(
  raw: string,
  people: readonly KnownPerson[],
  me: { readonly id: string; readonly name: string },
): Resolution {
  if (raw.toLowerCase() === 'me') return { ok: true, id: me.id, name: me.name };
  const wanted = normalizeName(raw);
  if (wanted === '') {
    return {
      ok: false,
      message: `@${raw} does not name anybody.`,
      reason: `@${raw} names nobody`,
    };
  }
  const byName = people.map((person) => ({
    person,
    username: usernameOf(person),
    name: normalizeName(person.name),
  }));
  return (
    one(
      raw,
      byName.filter((p) => p.username === wanted).map((p) => p.person),
    ) ??
    one(
      raw,
      byName.filter((p) => p.name === wanted).map((p) => p.person),
    ) ??
    one(
      raw,
      byName
        .filter((p) => p.name.startsWith(wanted) || (p.username?.startsWith(wanted) ?? false))
        .map((p) => p.person),
    ) ?? {
      ok: false,
      message: `Nobody called @${raw} is visible to you in this organization.`,
      reason: `nobody called @${raw}`,
    }
  );
}
