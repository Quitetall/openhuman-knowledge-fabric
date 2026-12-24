/**
 * What a question answered on the reader's own computer shows before the server has checked it
 * (ADR 0046 decision 7): where it is, and the model's words as they come, marked unchecked. The
 * checked answer, or the refusal, replaces it; nothing here is kept.
 */

export type DevicePhase = 'preparing' | 'writing' | 'checking' | 'elsewhere';

const SAID: Readonly<Record<DevicePhase, string>> = {
  preparing: 'Finding the records you can read for this question…',
  writing: 'is writing on this computer. Not yet checked against its sources.',
  checking: 'Checking the answer against its sources…',
  elsewhere: 'Your model on this computer couldn’t answer, so this is being answered here instead…',
};

export function UncheckedAnswer({
  phase,
  text,
  model,
}: {
  readonly phase: DevicePhase;
  readonly text: string;
  readonly model: string;
}) {
  return (
    <article
      className="kf-agent-answer"
      data-reader-phase={phase}
      aria-busy="true"
      style={{
        borderLeft: '3px dashed var(--kf-rule-strong)',
        paddingLeft: '0.75rem',
        display: 'grid',
        gap: 'calc(var(--kf-space) * 0.4)',
      }}
    >
      <p
        role="status"
        style={{ margin: 0, fontSize: 'var(--kf-size-small)', color: 'var(--kf-info)' }}
      >
        {phase === 'writing' ? `${model} ${SAID.writing}` : SAID[phase]}
      </p>
      {text === '' || phase === 'elsewhere' ? null : (
        <p style={{ margin: 0, whiteSpace: 'pre-wrap' }} data-testid="unchecked-text">
          {text}
        </p>
      )}
    </article>
  );
}
