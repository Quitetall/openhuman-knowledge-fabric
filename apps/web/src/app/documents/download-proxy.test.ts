import { describe, expect, it } from 'vitest';
import { relayedRange, safeDownloadResponse, sourceDisposition } from './download-proxy.js';

describe('document download proxy', () => {
  it('forwards only content headers and preserves the byte stream', async () => {
    const upstream = new Response('exact bytes', {
      headers: {
        'content-type': 'text/plain',
        'content-disposition': 'attachment; filename="exact.txt"',
        etag: '"sha256:abc"',
        'set-cookie': 'must-not-cross-boundary=1',
        'x-storage-key': 'secret/object/key',
      },
    });

    const response = safeDownloadResponse(upstream);

    expect(await response.text()).toBe('exact bytes');
    expect(response.headers.get('content-disposition')).toContain('exact.txt');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('x-storage-key')).toBeNull();
  });

  it('keeps a partial answer partial, with the range it covers', async () => {
    const upstream = new Response('ex', {
      status: 206,
      headers: {
        'content-type': 'audio/mp4',
        'content-range': 'bytes 0-1/11',
        'accept-ranges': 'bytes',
      },
    });
    const response = safeDownloadResponse(upstream);
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-1/11');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(await response.text()).toBe('ex');
    // Any other success is the whole file.
    expect(safeDownloadResponse(new Response('x', { status: 203 })).status).toBe(200);
  });

  it('relays one byte range a media element asks for, and nothing else', () => {
    expect(relayedRange('bytes=0-1')).toBe('bytes=0-1');
    expect(relayedRange('bytes=0-')).toBe('bytes=0-');
    expect(relayedRange(' bytes=-500 ')).toBe('bytes=-500');
    expect(relayedRange(null)).toBeUndefined();
    expect(relayedRange('bytes=-')).toBeUndefined();
    expect(relayedRange('bytes=0-1,4-5')).toBeUndefined();
    expect(relayedRange('items=0-1')).toBeUndefined();
    expect(relayedRange('bytes=0-1\r\nX-Evil: 1')).toBeUndefined();
  });

  it('forwards only disposition=inline to the API, and nothing else', () => {
    const q = (query: string) => sourceDisposition(new URLSearchParams(query));
    expect(q('disposition=inline')).toBe('?disposition=inline');
    expect(q('')).toBe('');
    expect(q('disposition=attachment')).toBe('');
    expect(q('disposition=inline&disposition=inline')).toBe('');
    expect(q('disposition=inline%0d%0aX-Evil:1')).toBe('');
    expect(q('other=1')).toBe('');
  });
});
