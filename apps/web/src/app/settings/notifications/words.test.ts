import { describe, expect, it } from 'vitest';
import { addressRefusal, serverNames, testFailure } from './words';

const SERVERS = ['https://ntfy.sh'];

describe('notification settings in words', () => {
  it('names the push servers by host, as the ntfy app shows them', () => {
    expect(serverNames(['https://ntfy.sh'])).toBe('ntfy.sh');
    expect(serverNames(['https://ntfy.sh', 'https://push.example.org'])).toBe(
      'ntfy.sh or push.example.org',
    );
    expect(serverNames([])).toBe('ntfy.sh');
  });

  it('turns each address rule the API names into something a person can act on', () => {
    const said = [
      'a push destination must be on a push server this deployment names (KF_NOTIFY_PUSH_SERVERS)',
      'a push destination is one topic of 24 to 64 letters, digits, - or _ (a short topic is guessable…)',
      'a push destination carries no user, password, query or fragment',
      'a push destination is at most 512 bytes',
      'a push destination must be a URL such as https://ntfy.sh/<topic>',
    ].map((message) => addressRefusal(message, SERVERS));
    for (const sentence of said) {
      expect(sentence).not.toMatch(/KF_|destination|deployment|<topic>/);
    }
    expect(new Set(said).size).toBe(said.length);
    expect(said[0]).toContain('ntfy.sh');
  });

  it('says why a test did not arrive, and that nothing was saved', () => {
    expect(testFailure('push_failed', 'the push server answered 500', SERVERS)).toMatch(
      /ntfy\.sh did not accept it.*not saved/,
    );
    expect(testFailure('test_push_too_soon', 'x', SERVERS)).toMatch(/a moment ago/);
    expect(testFailure('notify_person_only', 'x', SERVERS)).toMatch(/Only you/);
    expect(testFailure('something_else', 'x', SERVERS)).toMatch(/not saved/);
  });
});
