/**
 * What the notification settings page says when the API refuses an address or a test push, in
 * words a person can act on. The API's messages name rules and settings (they are written for
 * operators and logs); none of them, and none of these, ever repeats the address itself, which is
 * the capability to read the person's notifications.
 */

/** The push servers by their host names, as a person sees them in the ntfy app. */
export function serverNames(servers: readonly string[]): string {
  const names = servers.map((server) => {
    try {
      return new URL(server).host;
    } catch {
      return server;
    }
  });
  if (names.length <= 1) return names[0] ?? 'ntfy.sh';
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/** Why an address cannot be used, from the API's `invalid_destination` message. */
export function addressRefusal(message: string, servers: readonly string[]): string {
  if (message.includes('push server this deployment names')) {
    return `That address is not on ${serverNames(servers)}, the notification service this Knowledge Fabric sends to. Copy the address from the ntfy app again.`;
  }
  if (message.includes('topic of 24 to 64')) {
    return 'The name of your topic, the part after the last /, must be 24 to 64 letters, digits, - or _. A short name is easy to guess, and whoever guesses it can read your notifications.';
  }
  if (message.includes('no user, password, query or fragment')) {
    return 'Use the address on its own, with nothing after a ? or a #.';
  }
  if (message.includes('at most 512')) return 'That address is too long.';
  return 'That is not an address the ntfy app gives. It looks like https://ntfy.sh/ followed by your topic’s name.';
}

/** Why the test did not arrive, from the API's refusal. */
export function testFailure(code: string, message: string, servers: readonly string[]): string {
  if (code === 'invalid_destination') return addressRefusal(message, servers);
  if (code === 'test_push_too_soon') {
    return 'A test was sent a moment ago. Wait a few seconds, then try again.';
  }
  if (code === 'push_failed') {
    return `The test could not be sent: ${serverNames(servers)} did not accept it. Check that your phone has internet, then try again in a minute. Your address was not saved.`;
  }
  if (code === 'push_destination_unavailable') {
    return 'This server is not set up to send to phones yet. Urgent items reach you in the daily email instead.';
  }
  if (code === 'notify_person_only') {
    return 'Only you can change how you are told. An assistant acting for you cannot.';
  }
  return 'The test could not be sent. Try again in a minute. Your address was not saved.';
}
