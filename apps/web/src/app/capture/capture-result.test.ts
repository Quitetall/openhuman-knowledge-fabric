import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { UNVERIFIED_LABEL } from '../../lib/api/verification';
import { CaptureResult } from './capture-result';
import { captureRefusal, noteRefusal } from './refusal';

const outcome = {
  observationId: '019ff405-2ec7-736e-898a-1f5687a80a48',
  actionId: 'act-1',
  replayed: false,
  gestureId: 'g-1',
  lifecycleState: 'captured',
  verification: { verified: false, label: UNVERIFIED_LABEL },
};

describe('CaptureResult', () => {
  it('states the verification label on the result of a capture', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureResult, {
        state: { status: 'recorded', gestureId: 'g-2', outcome },
      }),
    );
    expect(html).toContain('Recorded.');
    expect(html).toContain(UNVERIFIED_LABEL);
    expect(html).toContain('data-verified="false"');
    expect(html).toContain(`/objects/${outcome.observationId}`);
  });

  it('says a replayed gesture was already recorded', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureResult, {
        state: { status: 'recorded', gestureId: 'g-2', outcome: { ...outcome, replayed: true } },
      }),
    );
    expect(html).toContain('Already recorded');
    expect(html).toContain(UNVERIFIED_LABEL);
  });

  it('names each attached file by its own name, never by its id', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureResult, {
        state: {
          status: 'recorded',
          gestureId: 'g-2',
          outcome,
          media: [
            {
              kind: 'photo',
              name: 'IMG_0001.jpg',
              artifactId: '019ff405-2ec7-736e-898a-1f5687a80a49',
              sha256: 'a'.repeat(64),
              replayed: false,
            },
          ],
        },
      }),
    );
    expect(html).toContain('>IMG_0001.jpg</a>');
    expect(html).toContain('href="/objects/019ff405-2ec7-736e-898a-1f5687a80a49"');
    expect(html).toContain('>Your observation</a>');
    // An id is an address here, never words on the page.
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/019ff405/);
  });

  it('says a refused capture was not recorded', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureResult, {
        state: { status: 'refused', gestureId: 'g-1', message: 'no live assignment' },
      }),
    );
    expect(html).toContain('Not recorded: no live assignment');
  });

  it('words an API refusal by its code alone, never echoing the code', () => {
    expect(captureRefusal('classification_not_granted')).toMatch(/Choose a wider group\.$/);
    expect(captureRefusal('no_live_assignment')).toMatch(/no current role/);
    expect(captureRefusal('invalid_capture_body')).toMatch(/couldn’t be read/);
    expect(captureRefusal('a_code_from_next_year')).not.toMatch(/a_code|_/);
  });

  it('says a note above the person’s clearance needs a clearance, not a choice on the form', () => {
    // A note has no classification field: "choose a wider group" would send them looking for one.
    expect(noteRefusal('classification_not_granted')).toMatch(/^A note is recorded for everyone/);
    expect(noteRefusal('classification_not_granted')).not.toMatch(/Choose/);
    expect(noteRefusal('no_live_assignment')).toBe(captureRefusal('no_live_assignment'));
  });
});
