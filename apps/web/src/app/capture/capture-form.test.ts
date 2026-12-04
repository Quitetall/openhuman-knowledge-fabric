import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The server action is never called by a static render; the stub keeps its server-only imports
// (session, cookies) out of this test.
vi.mock('./actions', () => ({ captureNote: vi.fn() }));

const { CaptureForm } = await import('./capture-form');

function render(classifications: readonly string[]): string {
  return renderToStaticMarkup(
    createElement(CaptureForm, {
      gestureId: 'gesture-0001',
      classifications,
      photoAccept: 'image/jpeg',
      voiceAccept: 'audio/webm',
    }),
  );
}

describe('Quick note form wording', () => {
  it('offers who-can-see choices in plain words, sending the raw value', () => {
    const html = render(['public', 'internal', 'confidential']);
    expect(html).toContain('<option value="internal" selected="">Everyone in the company</option>');
    expect(html).toContain('>Anyone, including outside the company</option>');
    expect(html).not.toMatch(/>internal<\/option>/);
  });

  it('uses generic examples and keeps record ids under "Advanced"', () => {
    const html = render(['internal']);
    expect(html).not.toMatch(/µV|eeg/i);
    expect(html).not.toContain('object ids');
    const advanced = html.indexOf('data-advanced="capture"');
    expect(advanced).toBeGreaterThan(-1);
    expect(html.indexOf('name="subjects"')).toBeGreaterThan(advanced);
  });
});
