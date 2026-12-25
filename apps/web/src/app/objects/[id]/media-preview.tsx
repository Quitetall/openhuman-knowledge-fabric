'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A photo shown in place, or a voice note played in place, from the record's own file.
 *
 * The bytes come through `/documents/:id/source?disposition=inline`: the same authorized read a
 * download is, as the signed-in person, never a public address. The API names the media type and
 * answers byte ranges, which Safari on an iPhone needs before it plays a recording.
 *
 * A browser that cannot show the format — Edge and a HEIC photo, an older Safari and a WebM
 * recording — reports an error; the element is then replaced by a sentence saying so, beside the
 * download link the panel always offers, rather than left as a broken frame. The error can come
 * before the page is interactive, so it is also checked once on mount.
 */
export function MediaPreview({
  kind,
  src,
  alt,
}: {
  readonly kind: 'photo' | 'voice';
  readonly src: string;
  /** The record's own words for what this is: its title. */
  readonly alt: string;
}) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const img = image.current;
    if (img !== null && img.complete && img.naturalWidth === 0) setFailed(true);
    if (audio.current?.error) setFailed(true);
  }, []);

  if (failed) {
    return (
      <p role="status" className="kf-status kf-status-neutral" data-media-preview="unsupported">
        {kind === 'photo'
          ? 'This browser can’t show this photo. Download it to see it.'
          : 'This browser can’t play this voice note. Download it to hear it.'}
      </p>
    );
  }
  if (kind === 'photo') {
    return (
      <figure style={{ margin: '0.75rem 0 0' }} data-media-preview="photo">
        <img
          ref={image}
          src={src}
          alt={alt}
          decoding="async"
          onError={() => setFailed(true)}
          style={{
            display: 'block',
            maxWidth: '100%',
            maxHeight: 'min(70vh, 40rem)',
            width: 'auto',
            height: 'auto',
            objectFit: 'contain',
            borderRadius: '0.5rem',
            border: '1px solid var(--kf-rule)',
            background: 'var(--kf-surface)',
          }}
        />
      </figure>
    );
  }
  return (
    <div style={{ margin: '0.75rem 0 0' }} data-media-preview="voice">
      <audio
        ref={audio}
        controls
        preload="metadata"
        src={src}
        aria-label={alt}
        onError={() => setFailed(true)}
        style={{ display: 'block', width: '100%', maxWidth: '32rem' }}
      >
        This browser can’t play recordings here. Download it to hear it.
      </audio>
    </div>
  );
}
