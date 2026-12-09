#!/usr/bin/env node
/**
 * kf-alert-route — the routed half of scripts/alert-dispatch.sh (ADR 0042).
 *
 *   alert-route.js send failure <unit> | heartbeat | urgent
 *       deliver to every destination the routing file names for the event; exit 1 if any failed
 *   alert-route.js check
 *       validate the routing file and read every secret it names; send nothing
 *   alert-route.js secrets <routes.json>
 *       list the secret files a routing file names, one "<file>\t<what>" per line; reads no
 *       secret and checks no file mode (provision-host.sh does that, as root)
 *
 *   KF_ALERT_ROUTES  default /etc/kf/alert/routes.json
 *
 * alert-dispatch.sh calls this only when the routing file exists; without one it behaves as it
 * always has (KF_ALERT_PROVIDER). Nothing here prints a URL, a token, a password or a provider's
 * answer.
 */

import { readFileSync } from 'node:fs';
import {
  alertFacts,
  DEFAULT_ROUTES_FILE,
  dispatch,
  httpsUrl,
  loadRoutes,
  parseRoutes,
  readSecret,
  secretFiles,
  type RoutableEvent,
} from './alert-routes.js';

function usage(): number {
  process.stderr.write(
    'usage: alert-route.js send {failure <unit>|heartbeat|urgent} | check | secrets <routes.json>\n',
  );
  return 2;
}

function routesFile(): string {
  const file = process.env['KF_ALERT_ROUTES'];
  return file === undefined || file === '' ? DEFAULT_ROUTES_FILE : file;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'secrets') {
    if (rest.length !== 1) return usage();
    const routes = parseRoutes(readFileSync(rest[0]!, 'utf8'));
    for (const { ref, what } of secretFiles(routes)) {
      process.stdout.write(
        `${ref.kind === 'file' ? ref.path : `credential:${ref.name}`}\t${what}\n`,
      );
    }
    return 0;
  }
  if (command === 'check') {
    if (rest.length !== 0) return usage();
    const routes = loadRoutes(routesFile());
    for (const [event, names] of routes.routes) {
      for (const name of names) {
        const d = routes.destinations.get(name)!;
        if (d.adapter !== 'email') {
          httpsUrl(readSecret(d.urlFile, `destination ${name}`, process.env), d.adapter, event);
        }
        if (d.adapter === 'ntfy' && d.tokenFile !== undefined) {
          readSecret(d.tokenFile, `destination ${name} token`, process.env);
        }
        if (d.adapter === 'email' && d.passwordFile !== undefined) {
          readSecret(d.passwordFile, `destination ${name} password`, process.env);
        }
      }
    }
    process.stdout.write(`${routesFile()}: valid\n`);
    return 0;
  }
  if (command !== 'send') return usage();

  const [event, unitArgument] = rest;
  let unit: string;
  switch (event) {
    case 'failure':
      if (unitArgument === undefined || unitArgument === '') return usage();
      unit = unitArgument;
      break;
    case 'heartbeat':
      unit =
        unitArgument === undefined || unitArgument === ''
          ? 'kf-alert-heartbeat.service'
          : unitArgument;
      break;
    case 'urgent':
      // Fixed: the push names nothing else, whatever it was called with.
      unit = 'kf-notify-urgent.service';
      break;
    default:
      return usage();
  }
  const routes = loadRoutes(routesFile());
  const kind: RoutableEvent = event;
  const webhookRouted = (routes.routes.get(kind) ?? []).some(
    (name) => routes.destinations.get(name)?.adapter === 'webhook',
  );
  const failed = await dispatch(routes, alertFacts(kind, unit, webhookRouted), {
    env: process.env,
    fetch,
  });
  if (failed.length > 0) {
    process.stderr.write(
      `${String(failed.length)} destination(s) did not accept the ${kind} alert for ${unit}; ` +
        'they have not been told\n',
    );
    return 1;
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Our own refusals are written to be read; anything else is summarized, never dumped,
    // because a stack or a library's message can quote a file's contents.
    const known =
      error instanceof Error &&
      (error.name === 'RoutesRejected' ||
        error.name === 'SecretRejected' ||
        error.name === 'DeliveryFailed');
    process.stderr.write(
      `alert routing refused: ${known ? (error as Error).message : 'unexpected failure'}\n`,
    );
    process.exitCode = 1;
  },
);
