---
schema: oh.war/atom/v1
adr_uuid: 01a2a9cc-bd1c-7793-8640-130751c07fce
local_alias: KF-ADR-0048
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-24
---

# ADR KF-0048: Google signs a person in to the account they already have, and never makes one

- **Status:** proposed 2026-12-24 (implemented as written; the owner's to accept)
- **Decision owner:** technical authority
- **Scope:** signing in to the Fabric's Keycloak realm through an external identity provider,
  Google first. Covers what the first sign-in proves, what each later one rests on, and what an
  unknown account gets.
- **Extends:** ADR 0040 decision 12 (an invitation makes a member). Leaves the API's identity
  link untouched: the Fabric still knows a person by the realm's (issuer, subject).

## Context

The owner (2026-12-24) wants people to sign in with their Google account as well as with a
password and one-time code, Remember me and passkeys. They also want Google never to make an
account. Only a person the Fabric already has may link Google, and an unknown Google account
gets a plain message.

Keycloak's stock first-login flow, `first broker login`, makes a Keycloak account for any
external account it has not seen (`idp-create-user-if-unique`). The realm's
`registrationAllowed: false` does not stop it, because brokering is not registration. The account
then reaches the Fabric, which refuses it as `unknown_subject` (no person is linked to that
subject). The refusal is correct, but by then an account exists that nobody invited. The stock
flow also offers `idp-auto-link`, which links an existing account when the external email is
verified and trusted.

## Decision

1. **The realm has its own first-login flow, `kf first broker login`, and every external
   provider uses it.** The flow has no step that makes an account or links one by itself. It
   finds the account whose email matches (`idp-detect-existing-broker-user`). If there is none,
   it stops on a page that says so and names who to ask. `tests/deployment/keycloak-realm.test.ts`
   pins the flow. Commissioning (`identity_provider_policy`) refuses a realm where any identity
   provider's first-login flow has `idp-create-user-if-unique` or `idp-auto-link`.
2. **The first link costs one full sign-in to that account.** That means its password and then
   its one-time code, or a passkey with user verification (the same pair the browser flow
   accepts). An account with neither is refused, and nothing is linked. It is not linked first
   and asked to enrol after. The email only chooses which account to ask about; it proves
   nothing.
3. **After linking, the provider's sign-in is enough.** A later Google sign-in matches the link
   by Google's subject identifier and asks nothing more of the realm. The account is then as
   strong as the person's Google sign-in, including Google's 2-Step Verification when they have
   it. The owner traded the Fabric's code for less friction at everyday sign-in.
4. **Nothing about Google reaches the Fabric.** Keycloak stores no Google token
   (`storeToken: false`). It does not overwrite the account's email or name from Google
   (`syncMode: IMPORT`, which only matters for an account Keycloak makes, and it makes none).
   The token the web receives is the same Keycloak account's as before.
5. **The web offers the provider only when the deployment lists it.** `KF_WEB_IDP_HINTS=google`
   adds **Sign in with Google**, which passes `kc_idp_hint=google` through `/auth/login`. A hint
   that list does not name is dropped. Keycloak's own page shows the provider either way.
6. **A running realm gets the change from a script, read back.**
   `scripts/deploy/configure-google-idp.mjs` applies the committed flow, its messages, the
   realm's binding and the provider through the admin API. It takes every credential from the
   environment only, refuses a drifted flow, and verifies each field by reading it back.

## Options rejected

- **Keycloak's stock flow.** It makes an account for every unknown Google address, whatever
  `registrationAllowed` says.
- **Automatic linking on a verified, trusted email (`idp-auto-link`, `trustEmail`).** A verified
  email proves that someone controls a Google account with that address. It does not prove that
  they are the Fabric's person: a Google account may use an address outside Gmail, and an address
  can change hands. The realm can ask for a stronger proof at no cost, so it does.
- **Linking only from the account console (`linkOnly: true`).** The proof is the same, a full
  sign-in. But it adds a detour through a page most people never open, for no added safety.
- **Linking an account that has no code yet, then enrolling it.** The link would rest on the
  password alone. That is weaker than any sign-in the browser flow accepts.
- **Asking for the Fabric's code after every Google sign-in (a post-login flow).** The owner
  wanted the code gone from everyday sign-in, and Google has its own second factor. This stays
  the first change to make if the trade proves wrong (below).
- **Saying nothing about whether an account exists.** A Google address with an account reaches
  the password page, and one without gets the no-account page, so the answer tells them apart.
  The owner asked for the plain message. While the Google client is in Testing, only the test
  users the owner lists get past Google at all.

## How we will know

- **No account is made, ever.** `apps/web/e2e/google-sign-in-live.test.mjs` walks a stand-in for
  Google against a real Keycloak and fails if any of these happen:
  - an unknown external account changes the realm's account count;
  - a link is made on the password alone;
  - a later sign-in passes a Keycloak page.

  On the host, a Keycloak account that no Fabric person is linked to is the measurement. Any
  account created after this change and not made by `kf invite` would mean the decision failed.

- **The trade in decision 3.** The realm keeps no login events (`eventsEnabled: false`), so
  this is the owner's review, not a counter. Two findings bring back the post-login flow that
  asks for the code: a linked Google account is ever taken over, or the people who link Google
  turn out not to use 2-Step Verification.
- **Friction.** If people reach the "no one-time code yet" page more than once each, the order
  of onboarding is wrong: enrolling the code should come before the invitation mentions Google.

## What this does not decide

- Other providers (Microsoft, a company's own). The flow and the commissioning rule already apply
  to any alias, but each provider needs its own client, its own check of what its email claim
  means, and the owner's say.
- Publishing the Google client beyond Testing, which needs Google's verification of the app.
- PKCE toward Google, which the script leaves off because it cannot be tested here.
- Access to anyone's Google data. Drive ingest is a separate grant with its own client.

## Consequences

The realm export gains one top-level flow and four subflows, three authenticator configs and two
English messages, and binds the flow as the realm's first-login flow. The web gains one optional
environment variable and the `/auth/error` wording for `unknown_subject` and `revoked_identity`.
The host needs the owner's Google client, one run of the script, and `KF_WEB_IDP_HINTS=google`.
