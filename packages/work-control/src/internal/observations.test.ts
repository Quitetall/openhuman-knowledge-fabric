import { ActionRejected } from '@kf/actions';
import { describe, expect, it } from 'vitest';
import { OBSERVATION_MATERIALIZERS, parseTags } from './observations.js';

function refusal(value: unknown): string {
  const r = parseTags(value);
  if (r.ok) throw new Error('expected a refusal');
  return r.message;
}

describe('parseTags', () => {
  it('accepts valid tags, and none', () => {
    expect(parseTags(['a', 'b-c_d.e', '0x', 'a'.repeat(64)])).toMatchObject({ ok: true });
    expect(parseTags(undefined)).toEqual({ ok: true, tags: [] });
  });
  it('lowercases upper case and rewrites nothing else', () => {
    expect(parseTags(['Foo'])).toEqual({ ok: true, tags: ['foo'] });
  });
  it('refuses a space, with a plain sentence', () => {
    expect(refusal(['Foo Bar'])).toBe(
      `Tag "Foo Bar" can't be used: tags are lowercase letters, digits, '.', '_' or '-', up to 64 characters.`,
    );
  });
  it('refuses a leading dash, 65 characters and an empty tag', () => {
    expect(refusal(['-x'])).toContain(`Tag "-x" can't be used`);
    expect(refusal(['a'.repeat(65)])).toContain("can't be used");
    expect(refusal([''])).toContain("can't be used");
  });
  it('refuses duplicates, including after lowercasing', () => {
    expect(refusal(['a', 'a'])).toContain('listed twice');
    expect(refusal(['a', 'A'])).toContain('listed twice');
  });
  it('refuses a non-list', () => {
    expect(refusal('a')).toBe('tags must be a list of strings');
    expect(refusal([1])).toBe('tags must be a list of strings');
  });
});

describe('record_observation refusal path', () => {
  it('raises ActionRejected, not a database error', async () => {
    const request = { targetIds: [], payload: { body: 'x', tags: ['Foo Bar'] } };
    const run = OBSERVATION_MATERIALIZERS['record_observation']!(
      {} as never,
      request as never,
      {} as never,
    );
    await expect(run).rejects.toBeInstanceOf(ActionRejected);
    await expect(run).rejects.toMatchObject({ message: expect.stringContaining('Foo Bar') });
  });
});
