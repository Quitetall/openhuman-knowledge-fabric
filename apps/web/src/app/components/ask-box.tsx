import Link from 'next/link';
import { AI_ANSWERS_PATH } from '../../lib/agent/answers-setting';
import { MeaningSwitch } from './meaning-switch';

/**
 * Home's one box: ask a question or search, the first thing on the page.
 *
 * A plain GET form back to Home, so it works without script and a question is an address. "Ask"
 * is offered only when this deployment has a model to answer with; "Search" always is. Pressing
 * Enter uses the first button, so Enter asks when asking is possible and searches otherwise.
 *
 * The "Search by meaning" switch chooses which list of records is shown under the box; it does not
 * change how a question is answered. Flipping it re-runs the page in the mode it is in.
 */
export function AskBox({
  question,
  canAsk,
  meaning,
  mode,
}: {
  readonly question: string;
  readonly canAsk: boolean;
  readonly meaning: boolean;
  readonly mode: 'ask' | 'search';
}) {
  return (
    <section className="kf-askbox" aria-labelledby="askbox-heading">
      <h2 id="askbox-heading" className="kf-askbox-heading">
        Ask or search your records
      </h2>
      <form action="/" method="get" role="search" className="kf-askbox-form">
        <label htmlFor="askbox-q" className="kf-sr-only">
          Your question or search words
        </label>
        <input
          id="askbox-q"
          type="search"
          name="q"
          required
          maxLength={512}
          defaultValue={question}
          // Short enough to fit a phone-width box (390px): the longer "For example: what changed
          // in the last calibration procedure?" was cut off at "calibration proce". An input's
          // placeholder cannot change with the viewport without script, and this form works
          // without script, so one short placeholder serves every width.
          placeholder={canAsk ? 'e.g. what changed this week?' : 'e.g. calibration procedure'}
          className="kf-control kf-control-large"
          autoComplete="off"
        />
        <div className="kf-askbox-actions">
          {canAsk ? (
            <button
              type="submit"
              name="mode"
              value="ask"
              className="kf-button kf-button-primary kf-button-large"
            >
              Ask
            </button>
          ) : null}
          <button
            type="submit"
            name="mode"
            value="search"
            className={`kf-button kf-button-large${canAsk ? '' : ' kf-button-primary'}`}
          >
            Search
          </button>
        </div>
        <MeaningSwitch
          on={meaning}
          submitter={`button[name="mode"][value="${canAsk && mode === 'ask' ? 'ask' : 'search'}"]`}
        />
      </form>
      <p className="kf-askbox-note">
        {canAsk ? (
          'Answers come only from records you can see, and list their sources.'
        ) : (
          <>
            Written answers aren’t set up here yet; Search finds every record you can see.{' '}
            <Link href={AI_ANSWERS_PATH}>Turn on AI answers</Link>
          </>
        )}
      </p>
    </section>
  );
}
