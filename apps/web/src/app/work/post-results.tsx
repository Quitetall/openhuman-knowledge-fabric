import Link from 'next/link';
import { itemHref, type ResultLine } from './post-lines';
import type { QuickAddState } from './state';

/**
 * What a post did, one line for each line the person wrote: done, with the item it opened or
 * changed linked; or not applied, quoting the line and the API's sentence saying why. Told apart
 * by a glyph and a word as well as by colour (SAS §24B). The lines not applied are back in the box
 * above, so the person fixes them there and posts again.
 */

function Linked({ text, item }: { readonly text: string; readonly item: string | null }) {
  if (item === null) return <>{text}</>;
  const at = text.indexOf(item);
  const link = (
    <Link href={itemHref(item)} prefetch={false}>
      {item}
    </Link>
  );
  if (at === -1) {
    return (
      <>
        {text} {link}
      </>
    );
  }
  return (
    <>
      {text.slice(0, at)}
      {link}
      {text.slice(at + item.length)}
    </>
  );
}

function ResultItem({ line }: { readonly line: ResultLine }) {
  if (line.ok) {
    return (
      <li className="kf-post-line kf-post-done" data-ok="true" data-line={line.line}>
        <span aria-hidden="true" className="kf-post-glyph">
          ✓
        </span>
        <span className="kf-sr-only">Done: </span>
        <Linked text={line.text} item={line.ref} />
      </li>
    );
  }
  return (
    <li className="kf-post-line kf-post-failed" data-ok="false" data-line={line.line}>
      <span aria-hidden="true" className="kf-post-glyph">
        ✗
      </span>
      <span className="kf-sr-only">Not applied: </span>
      {line.input === '' ? null : (
        <>
          <q className="kf-post-input">{line.input}</q>{' '}
        </>
      )}
      {line.text}
    </li>
  );
}

export function PostResults({ state }: { readonly state: QuickAddState }) {
  if (state.refused !== null) {
    return (
      <p role="alert" className="kf-status kf-status-error" data-post-refused="">
        Nothing was posted: {state.refused}
      </p>
    );
  }
  if (state.lines.length === 0) return null;
  const failed = state.lines.some((line) => !line.ok);
  return (
    <div role="status" aria-live="polite" className="kf-post-results" data-post-results="">
      {state.summary === null ? null : (
        <p className="kf-post-summary">
          {state.summary}
          {failed ? '. What was not applied is back in the box to fix and post again.' : '.'}
        </p>
      )}
      <ol className="kf-post-lines">
        {state.lines.map((line) => (
          <ResultItem key={line.line} line={line} />
        ))}
      </ol>
    </div>
  );
}
