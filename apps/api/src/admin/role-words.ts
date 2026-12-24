/**
 * A role named in words, as the web application names it (`roleWords` in
 * apps/web/src/lib/auth/identity-label.ts): `av3000_programme` is "Av3000 programme".
 *
 * A role assignment is a record like any other, and its title is read wherever records are: the
 * master document states "Role assignment “…” is active." from it. So the title is written in
 * words, never as the role's id, which stays in `org.role_assignment.role_id`.
 */
export function roleWords(roleId: string): string {
  const words = roleId.replaceAll('_', ' ').trim();
  return words === '' ? roleId : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

/** The title of a person's assignment to `roleId`. */
export function assignmentTitle(roleId: string): string {
  return `${roleWords(roleId)} assignment`;
}
