import { describe, expect, it } from 'vitest';
import { parseReadCursor, readCursorCookie } from './read-cursor';

describe('the read cursor', () => {
  const a = { actorId: '00000000-0000-4000-8000-00000000000a', organizationId: 'org-1' };

  it('has one cookie per person and organization, named without either id', () => {
    const name = readCursorCookie(a);
    expect(name).toMatch(/^kf-md-read-[0-9a-f]{20}$/);
    expect(name).not.toContain(a.actorId);
    expect(readCursorCookie({ ...a, organizationId: 'org-2' })).not.toBe(name);
    expect(readCursorCookie({ ...a, actorId: '00000000-0000-4000-8000-00000000000b' })).not.toBe(
      name,
    );
    expect(readCursorCookie({ ...a })).toBe(name);
  });

  it('accepts an instant and refuses anything else, or the future', () => {
    const now = Date.UTC(2026, 11, 24, 12);
    expect(parseReadCursor('2026-12-20T08:00:00.000Z', now)).toBe('2026-12-20T08:00:00.000Z');
    expect(parseReadCursor('2026-12-20T09:00:00+01:00', now)).toBe('2026-12-20T08:00:00.000Z');
    for (const bad of [
      undefined,
      '',
      'yesterday',
      '2026-12-20',
      '1999-12-31T23:59:59Z',
      '2026-12-25T12:00:00Z',
      `2026-12-20T08:00:00Z${'0'.repeat(40)}`,
    ]) {
      expect(parseReadCursor(bad, now)).toBeUndefined();
    }
  });
});
