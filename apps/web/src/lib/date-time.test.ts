import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DateTime } from '../app/components/date-time';
import { formatDateTime, formatDateTimeUtc, isInstant } from './date-time';

const AT = '2026-12-22T06:08:00.551Z';

describe('formatDateTime', () => {
  it('writes "22 Dec 2026, 06:08" for an en-GB reader in UTC', () => {
    expect(formatDateTime(AT, { locale: 'en-GB', timeZone: 'UTC' })).toBe('22 Dec 2026, 06:08');
  });

  it('follows the reader’s time zone', () => {
    expect(formatDateTime(AT, { locale: 'en-GB', timeZone: 'Europe/Paris' })).toBe(
      '22 Dec 2026, 07:08',
    );
    expect(formatDateTime(AT, { locale: 'en-GB', timeZone: 'America/New_York' })).toBe(
      '22 Dec 2026, 01:08',
    );
  });

  it('follows the reader’s locale', () => {
    expect(formatDateTime(AT, { locale: 'fr-FR', timeZone: 'UTC' })).toBe('22 déc. 2026, 06:08');
    expect(formatDateTime(AT, { locale: 'en-US', timeZone: 'UTC' })).toBe('Dec 22, 2026, 06:08 AM');
  });

  it('reads PostgreSQL’s JSON form, microseconds and offset included', () => {
    expect(
      formatDateTime('2026-12-22T06:08:00.585226+00:00', { locale: 'en-GB', timeZone: 'UTC' }),
    ).toBe('22 Dec 2026, 06:08');
  });

  it('returns what it was given when that is not an instant, never "Invalid Date"', () => {
    expect(formatDateTime('not a date', { locale: 'en-GB' })).toBe('not a date');
    expect(formatDateTimeUtc('not a date')).toBe('not a date');
  });

  it('labels the server’s form as UTC, since the server cannot know the reader’s zone', () => {
    expect(formatDateTimeUtc(AT)).toBe('22 Dec 2026, 06:08 UTC');
  });
});

describe('isInstant', () => {
  it('takes an instant with an offset, not a date, a bare time or prose', () => {
    expect(isInstant(AT)).toBe(true);
    expect(isInstant('2026-12-22T06:08:00.585226+00:00')).toBe(true);
    expect(isInstant('2026-12-22')).toBe(false);
    expect(isInstant('2026-12-22T06:08:00')).toBe(false);
    expect(isInstant('Rev 2026-12-22T06:08:00Z')).toBe(false);
  });
});

describe('<DateTime>', () => {
  it('keeps the exact instant in <time dateTime> and renders the UTC form on the server', () => {
    expect(renderToStaticMarkup(createElement(DateTime, { iso: AT }))).toBe(
      `<time dateTime="${AT}">22 Dec 2026, 06:08 UTC</time>`,
    );
  });
});
