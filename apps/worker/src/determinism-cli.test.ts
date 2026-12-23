import { describe, expect, it } from 'vitest';
import { determinismLimit, withoutCompiler } from './determinism-cli.js';

describe('kf-compiler-determinism takes a bounded sample size', () => {
  it('defaults to five and accepts 1 to 100', () => {
    expect(determinismLimit([])).toBe(5);
    expect(determinismLimit(['--limit', '1'])).toBe(1);
    expect(determinismLimit(['--limit', '100'])).toBe(100);
  });

  it('refuses anything else rather than guessing', () => {
    for (const argv of [
      ['--limit'],
      ['--limit', '0'],
      ['--limit', '101'],
      ['--limit', '-3'],
      ['5'],
    ]) {
      expect(() => determinismLimit(argv), argv.join(' ')).toThrow(/usage/);
    }
  });
});

describe('a host with no Liminal compiler', () => {
  it('passes when nothing was ever compiled through Liminal, and says why', () => {
    expect(withoutCompiler(0)).toMatch(
      /no Liminal compiler is configured.*no recorded compilation/,
    );
  });

  it('refuses, by count, when there are recorded compilations it cannot re-run', () => {
    expect(() => withoutCompiler(3)).toThrow(/3 recorded compilation\(s\) cannot be re-run/);
  });
});
