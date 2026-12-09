---
schema: oh.war/atom/v1
adr_uuid: 01a25b05-03a3-7605-a662-f9336f96e76a
local_alias: KF-ADR-0042
role: adr
jurisdiction: bound
order: 30
classification: public
status: proposed
decided: 2026-12-09
---

# ADR KF-0042: Alerts are routed to destinations through adapters

- **Status:** proposed 2026-12-09
- **Decision owner:** the owner approved the change on 2026-12-09 ("one general notification
  surface that routes events to pluggable destination adapters"); the design below is recorded
  by the technical authority's agent
- **Scope:** how `scripts/alert-dispatch.sh` decides where an alert goes, what each destination
  may receive, where destination secrets live, and what happens to the daily digest e-mail
- **Builds on:** the alert path's data-boundary rules in the header of
  `scripts/alert-dispatch.sh`, ADR 0040 decision 9 (the urgent push and the daily digest,
  KF-SAS-RQ-274) and `docs/deployment/phone-alerts.md`

## Context

KF had two hard-wired alert paths. `KF_ALERT_PROVIDER=webhook` posts the `kf.alert.v1` JSON
payload to one URL; `KF_ALERT_PROVIDER=ntfy-healthchecks` sends a fixed line to one ntfy topic and
the daily heartbeat to Healthchecks. A deployment could have exactly one of them. Sending a
failure to a phone AND an inbox, or adding an e-mail destination at all, meant a code change.
Separately, kf-notify sends the per-person daily digest over SMTP with its own settings
(`/etc/kf/notify/smtp.json`).

The rules the alert path already keeps are not up for change: no log text and no record content
leaves the host; a phone or inbox gets a fixed generic line; a URL is a credential and lives
only in an owner-only file or a systemd credential; HTTP goes over HTTPS only; failure is loud
(retried, then a non-zero exit) with no `OnFailure=` loop; and a daily heartbeat lets a receiver
notice a dead alerter by its absence.

## Decision

1. **Four event kinds.** `failure` (a unit failed; `OnFailure=kf-alert@%n.service`),
   `heartbeat` (the daily proof the path works), `urgent` (ADR 0040's person-facing push) and
   `digest` (the daily Needs-you e-mail). The first three are routable now (decision 6).

2. **One routing file**, `/etc/kf/alert/routes.json` (`KF_ALERT_ROUTES` names another),
   schema `kf.alert.routes.v1`:

   ```json
   {
     "schema": "kf.alert.routes.v1",
     "destinations": {
       "phone": { "adapter": "ntfy", "urlFile": "/etc/kf/alert/ntfy-url" },
       "ops-mail": {
         "adapter": "email",
         "host": "smtp.example.org",
         "port": 465,
         "security": "tls",
         "username": "alerts@example.org",
         "passwordFile": "/etc/kf/alert/smtp-password",
         "from": "kf@example.org",
         "to": ["ops@example.org"]
       },
       "deadman": { "adapter": "healthchecks", "urlFile": "/etc/kf/alert/heartbeat-url" }
     },
     "routes": { "failure": ["phone", "ops-mail"], "urgent": ["phone"], "heartbeat": ["deadman"] }
   }
   ```

   It is owner-only (no group or other bits, a regular file owned by the sending account, at
   most 64 KiB), because whoever can edit it can silence the alerts or redirect them. It is
   validated strictly before anything is sent: an unknown key, adapter or event, a route naming
   an undefined destination or naming one twice, an empty route, a destination routed nowhere,
   or an adapter given an event it does not carry is a refusal, not a warning.

3. **Four adapters**, each with the events it may carry:

   | Adapter        | Carries                    | Sends                                                     | Accepted when                     |
   | -------------- | -------------------------- | --------------------------------------------------------- | --------------------------------- |
   | `ntfy`         | failure, urgent            | the fixed line for the event, optional `tokenFile` bearer | ntfy echoes the exact line        |
   | `email`        | failure, urgent            | a fixed subject and the fixed line                        | the relay accepts every recipient |
   | `webhook`      | failure, urgent, heartbeat | the `kf.alert.v1` payload, unchanged                      | HTTP 2xx                          |
   | `healthchecks` | heartbeat                  | an empty body                                             | the body is exactly `OK`          |

   The fixed lines are today's: `Service needs attention. Check the service locally.` and
   `Something in Knowledge Fabric needs you. Open Needs you.`. Neither names a host, unit,
   record, person or organization. The heartbeat does not go to a phone or an inbox: its value
   is a receiver alerting on absence, which neither can do. A failure does not go to
   Healthchecks, where a ping reads as "alive".

   `email` requires `security` `tls` or `starttls`; there is no clear-text option, unlike the
   digest's loopback exception, because an alert names this deployment to a relay off the host.
   `username` and `passwordFile` come together or not at all. Addresses are single plain
   addresses, so no header can be injected through them.

4. **Secrets stay where they are today.** Every URL, token and password is named in the routing
   file by reference, never written into it: an absolute path to an owner-only file (the same
   mode check as every other secret, `readSecretFile` in `@kf/operations`), or
   `credential:<name>`, a credential systemd loaded for the unit, checked by the release's native
   custody helper exactly as the shell path checks it. A unit in systemd custody accepts only
   `credential:` references. The helper admits only the names it already knows; today that is
   `ntfy-url` and `heartbeat-url` for the alert path (decision 7). HTTP adapters accept only
   `https://` URLs without a user or password, refuse redirects, bound the time and the answer's
   size, and no error names a URL or quotes a provider's answer.

5. **Delivery is to every routed destination, and partial is failure.** All destinations for the
   event are attempted at once; each is retried (three attempts, five seconds apart; a
   configuration fault is not retried). The run exits non-zero if any destination did not accept
   the alert, naming the destination and adapter but not its URL. `kf-alert@.service` still has
   no `OnFailure=`.

6. **The digest is not routed in this change.** kf-notify sends each person their own digest, to
   their own address, with content the database decides each row may carry
   (`core.needs_you_digest`). That is not an operator destination with a fixed line, and moving
   its relay into the routing file would need kf-notify (a different account) to read a file
   owned by kf-alert, or a second copy with the relay password. So `digest` is a declared event
   kind, a route for it is refused with a message that says the digest still uses
   `KF_NOTIFY_SMTP_FILE`, and the follow-up is: kf-notify reads its SMTP relay from an `email`
   destination named in its own routing file (`/etc/kf/notify/alert-routes.json`), replacing
   `smtp.json`.

7. **Not built now.** Slack, Discord and Matrix: each would be one more adapter entry (a
   settings parser, the events it carries, a sender), with no change to routing or validation.
   New systemd credential names for the e-mail password or an ntfy token need the custody
   helper's allowlist (`scripts/deploy/credential-custody.c`) extended and a rebuilt,
   root-protected helper; until then those secrets are owner-only files.

8. **Backward compatible.** Without a routing file, `alert-dispatch.sh` behaves exactly as before:
   `KF_ALERT_PROVIDER` selects `webhook` or `ntfy-healthchecks`. With one, it runs
   `apps/notify/dist/alert-route.js` and `KF_ALERT_PROVIDER` is not read. The urgent push sent by
   kf-notify uses kf-notify's own routing file, `/etc/kf/notify/alert-routes.json`
   (`KF_ALERT_ROUTES` in `kf-notify@.service`), because kf-notify cannot read kf-alert's
   secrets. Per-person ntfy destinations (`PUT /notification-destination`) are unchanged: kf-notify
   still sends to them itself.

9. **Provisioning.** `provision-host.sh` checks a routing file like a secret (owner-only, owned
   by `kf-alert` or `kf-notify`), runs `alert-route.js secrets` to list the files it names, and
   treats each as a human input: an empty owner-only placeholder is created, and `--check` lists
   it until it holds a value. With a routing file present, `/etc/kf/alert/webhook-url` is no
   longer asked for; it stays as an empty 0600 placeholder, because the units still name it.
   The units no longer refuse to start on an empty webhook file (`ExecStartPre=test -s`): the
   dispatcher fails the unit itself when neither is usable, and the optional routing file is not
   named in a unit, where commissioning would inspect it as a secret that must exist.

## Options rejected

- **Rewrite `alert-dispatch.sh` in Node.** The shell path is the tested fallback and the one every
  installed drop-in starts; replacing it would change the behaviour of hosts that never write a
  routing file. The script stays the entry point and hands off only when routing is configured.
- **A routing table in an environment file.** Environment files on this host are mode 0640 with
  a group reader; the routing file decides where alerts go and is held to the secret rule.
- **Put URLs and passwords in the routing file.** One file would then be every destination's
  credential at once, and could not be split between systemd credentials and files.
- **Send the heartbeat to every destination.** A daily push to a phone trains its reader to
  ignore it, and an inbox cannot alert on a missing message.
- **Route the digest through the alert path now.** Decision 6.

## How we will know

- `tests/deployment/alert-routing.test.ts` runs `alert-dispatch.sh` against a local HTTPS server
  and SMTP servers: every adapter delivers, the fixed lines carry nothing else, a
  cleartext URL, a group-readable secret file, a group-readable routing file and an unknown
  adapter are refused, a relay without STARTTLS never receives the password, one failing
  destination fails the run without stopping the others, and with no routing file the single
  webhook still works.
- `apps/notify/src/alert-routes.test.ts` holds the validation rules one refusal at a time, and the
  `kf.alert.v1` key set.
- `tests/deployment/provision-host.test.ts` holds that `--check` lists the routing file's
  posture and every secret file it names, and reports an invalid routing file with the reason.

## Consequences

- Adding a destination is an edit to the routing file and one owner-only file, not a code change.
- A host with a routing file needs `apps/notify/dist` (shipped in every release) on the alert
  path; `kf-alert` already runs Node.
- The digest's SMTP relay is still configured in `/etc/kf/notify/smtp.json` until the follow-up
  in decision 6.
