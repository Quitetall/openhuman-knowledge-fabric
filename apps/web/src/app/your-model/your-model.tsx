'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { readerModelName, readerModelOrigin } from '@kf/agent/loopback';
import {
  findServers,
  listModels,
  testReaderModel,
  type FoundServer,
} from '../../lib/reader-model/client';
import {
  forgetReaderModel,
  saveReaderModel,
  useSavedReaderModel,
  type SavedReaderModel,
} from '../../lib/reader-model/saved';

/**
 * The choice of model for this device, made in the browser (ADR 0046 decision 5). Plain words for
 * a person on Windows who has never run a model: what is saved, how to find one, how to set one up.
 */

const SUGGESTED = [
  { name: 'llama3.2:3b', size: '2.0 GB', note: 'a good start on most laptops' },
  { name: 'qwen2.5:3b', size: '1.9 GB', note: 'similar, sometimes better at short facts' },
  { name: 'llama3.2:1b', size: '1.3 GB', note: 'for an older or slower computer' },
  {
    name: 'gemma3:4b',
    size: '3.4 GB',
    note: 'better answers, if the computer has a graphics card',
  },
] as const;

type Looked =
  | { readonly kind: 'idle' }
  | { readonly kind: 'looking' }
  | { readonly kind: 'done'; readonly found: readonly FoundServer[] };

type Tested =
  | { readonly kind: 'idle' }
  | { readonly kind: 'testing' }
  | { readonly kind: 'ok'; readonly ms: number; readonly thinks: boolean }
  | { readonly kind: 'failed'; readonly message: string };

function serverName(saved: SavedReaderModel): string {
  if (saved.kind === 'ollama') return 'Ollama';
  if (saved.kind === 'lm_studio') return 'LM Studio';
  return 'a model server';
}

export function YourModel({ organizationModel }: { readonly organizationModel: boolean }) {
  const saved = useSavedReaderModel();
  const [looked, setLooked] = useState<Looked>({ kind: 'idle' });
  const [tested, setTested] = useState<Tested>({ kind: 'idle' });
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);

  async function look() {
    setLooked({ kind: 'looking' });
    const { found } = await findServers();
    setLooked({ kind: 'done', found });
  }

  async function test(choice: SavedReaderModel) {
    setTested({ kind: 'testing' });
    try {
      setTested({ kind: 'ok', ...(await testReaderModel(choice.origin, choice.model)) });
    } catch (error: unknown) {
      setTested({
        kind: 'failed',
        message: error instanceof Error ? error.message : 'Your model could not be reached.',
      });
    }
  }

  function choose(server: FoundServer, model: string) {
    const choice = saveReaderModel({ origin: server.origin, model, kind: server.kind });
    setLooked({ kind: 'idle' });
    void test(choice);
  }

  return (
    <div style={{ display: 'grid', gap: 'calc(var(--kf-space) * 1.5)' }}>
      <section
        aria-labelledby="saved-heading"
        data-reader-model={saved === undefined ? 'none' : saved === null ? undefined : 'saved'}
      >
        <h2 id="saved-heading">On this computer</h2>
        {saved === null ? (
          <p className="kf-muted">Checking…</p>
        ) : saved === undefined ? (
          <p>
            No model is chosen on this computer, so Ask is answered{' '}
            {organizationModel ? 'by your organization’s model' : 'with the records that match'}.
          </p>
        ) : (
          <>
            <p data-testid="saved-model">
              Ask is answered by <strong>{saved.model}</strong> in {serverName(saved)} on this
              computer ({saved.origin.replace(/^https?:\/\//u, '')}).
            </p>
            <p style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="kf-button"
                onClick={() => void test(saved)}
                disabled={tested.kind === 'testing'}
              >
                {tested.kind === 'testing' ? 'Testing…' : 'Test it'}
              </button>
              <button
                type="button"
                className="kf-button"
                onClick={() => {
                  forgetReaderModel();
                  setTested({ kind: 'idle' });
                }}
              >
                Stop using it
              </button>
            </p>
          </>
        )}
        {tested.kind === 'ok' ? (
          <p role="status" className="kf-status kf-status-success" data-reader-test="ok">
            It works: your model answered in {(tested.ms / 1000).toFixed(1)} seconds.
            {tested.thinks ? ' It thinks before it answers, so its answers take longer.' : null}
          </p>
        ) : tested.kind === 'failed' ? (
          <p role="alert" className="kf-status kf-status-warning" data-reader-test="failed">
            {tested.message} Check that the app is running and allows this site (the steps below),
            then test again.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="find-heading">
        <h2 id="find-heading">Find a model on this computer</h2>
        <p>
          This looks for Ollama and LM Studio on this computer. Your browser may ask whether this
          site may connect to apps on this device: choose <strong>Allow</strong>.
        </p>
        <p>
          <button
            type="button"
            className="kf-button kf-button-primary"
            onClick={() => void look()}
            disabled={looked.kind === 'looking'}
          >
            {looked.kind === 'looking' ? 'Looking…' : 'Look for a model'}
          </button>
        </p>
        {looked.kind !== 'done' ? null : looked.found.length === 0 ? (
          <p role="status" className="kf-status kf-status-warning" data-reader-find="none">
            No model answered. If Ollama or LM Studio is running, it may not allow this site yet
            (see “Set one up” below), or your browser may have been told not to let this site reach
            apps on this computer: click the icon at the left of the address bar to check.
          </p>
        ) : (
          <ul
            data-reader-find="found"
            style={{ display: 'grid', gap: '0.75rem', paddingLeft: '1.2rem' }}
          >
            {looked.found.map((server) => (
              <li key={server.origin}>
                <strong>{server.name}</strong>{' '}
                {server.models.length === 0 ? (
                  <span>is running but has no model yet. Get one with the steps below.</span>
                ) : (
                  <span
                    style={{
                      display: 'flex',
                      gap: '0.5rem',
                      flexWrap: 'wrap',
                      marginTop: '0.3rem',
                    }}
                  >
                    {server.models.map((model) => (
                      <button
                        key={model}
                        type="button"
                        className="kf-button"
                        onClick={() => choose(server, model)}
                        data-reader-choose={model}
                      >
                        Use {model}
                      </button>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="setup-heading">
        <h2 id="setup-heading">Set one up</h2>
        <details>
          <summary>With Ollama on Windows (simplest)</summary>
          <ol>
            <li>
              Download Ollama for Windows from <strong>ollama.com/download</strong> and run{' '}
              <strong>OllamaSetup.exe</strong>. It installs for your account only; you don’t need to
              be an administrator. It needs about 4 GB of disk, plus the model.
            </li>
            <li>
              Let this site use it. Open Start, type <strong>environment variables</strong>, and
              choose <strong>Edit environment variables for your account</strong>. Under User
              variables choose <strong>New…</strong>, enter the name <code>OLLAMA_ORIGINS</code> and
              the value <CopyText text={origin} />, then OK and OK again. (If{' '}
              <code>OLLAMA_ORIGINS</code> is already there, choose Edit… and add a comma and this
              address at the end.)
            </li>
            <li>
              Restart Ollama: right-click the Ollama icon by the clock (click ^ if you don’t see
              it), choose <strong>Quit Ollama</strong>, then open Ollama again from Start.
            </li>
            <li>
              Get a model. Open Start, type <strong>PowerShell</strong>, open it, type{' '}
              <code>ollama pull llama3.2:3b</code> and press Enter. It downloads about 2 GB.
            </li>
            <li>Come back here and choose “Look for a model”.</li>
          </ol>
        </details>
        <details>
          <summary>With LM Studio</summary>
          <ol>
            <li>
              Download LM Studio from <strong>lmstudio.ai</strong> and install it.
            </li>
            <li>
              In LM Studio, search for a small model, such as <strong>Llama 3.2 3B Instruct</strong>{' '}
              or <strong>Qwen2.5 3B Instruct</strong>, and download it.
            </li>
            <li>
              Open the <strong>Developer</strong> tab, switch the server on, and in its settings
              turn on <strong>Enable CORS</strong>. The address it shows should be
              http://127.0.0.1:1234.
            </li>
            <li>
              Load the model you downloaded, then come back here and choose “Look for a model”.
            </li>
          </ol>
        </details>
        <details>
          <summary>Which model?</summary>
          <p>Smaller models answer sooner; larger ones answer better. For Ollama:</p>
          <ul>
            {SUGGESTED.map((model) => (
              <li key={model.name}>
                <code>{model.name}</code> ({model.size}): {model.note}
              </li>
            ))}
          </ul>
          <p className="kf-footnote">
            On a laptop without a graphics card, an answer can take half a minute or more.
          </p>
        </details>
        <details>
          <summary>Another address</summary>
          <OtherAddress onSaved={(choice) => void test(choice)} />
        </details>
      </section>

      <section aria-labelledby="privacy-heading">
        <h2 id="privacy-heading">What your model sees</h2>
        <ul>
          <li>
            For each question, the few records you can read that best match it, and the question
            itself. Never a record you can’t read.
          </li>
          <li>Each record it is given is recorded as read for you, as any answer’s records are.</li>
          <li>
            Your model app may keep its own history on this computer; Knowledge Fabric does not
            control that.
          </li>
          <li>
            On a phone, or a computer without a model, Ask is answered{' '}
            {organizationModel ? 'by your organization’s model' : 'with the records that match'}.
          </li>
        </ul>
      </section>
    </div>
  );
}

function CopyText({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <code data-testid="ollama-origins">{text || '…'}</code>{' '}
      <button
        type="button"
        className="kf-button kf-button-small"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => setCopied(true));
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </>
  );
}

function OtherAddress({ onSaved }: { readonly onSaved: (choice: SavedReaderModel) => void }) {
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [models, setModels] = useState<readonly string[] | undefined>(undefined);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const raw = String(form.get('origin') ?? '');
    const model = String(form.get('model') ?? '').trim();
    let origin: string;
    try {
      origin = readerModelOrigin(raw);
    } catch (error: unknown) {
      setProblem(
        error instanceof Error ? error.message : 'That is not an address on this computer.',
      );
      return;
    }
    if (model === '') {
      try {
        setModels(await listModels(origin));
        setProblem(undefined);
      } catch (error: unknown) {
        setProblem(error instanceof Error ? error.message : 'Nothing answered there.');
      }
      return;
    }
    if (readerModelName(model) === undefined) {
      setProblem('That is not a model name a model server lists.');
      return;
    }
    setProblem(undefined);
    onSaved(saveReaderModel({ origin, model, kind: 'other' }));
  }

  return (
    <form onSubmit={(event) => void submit(event)} style={{ display: 'grid', gap: '0.5rem' }}>
      <p className="kf-footnote">
        Any app on this computer that speaks the OpenAI-compatible API. Only addresses on this
        computer (127.0.0.1 or localhost) are accepted.
      </p>
      <label>
        <span>Address</span>
        <input
          name="origin"
          className="kf-control"
          placeholder="http://127.0.0.1:8080"
          autoComplete="off"
          required
        />
      </label>
      <label>
        <span>Model name (leave empty to list them)</span>
        <input name="model" className="kf-control" autoComplete="off" list="other-models" />
        <datalist id="other-models">
          {(models ?? []).map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      </label>
      {models === undefined ? null : (
        <p role="status" className="kf-footnote">
          {models.length === 0 ? 'It lists no models.' : `It lists: ${models.join(', ')}.`}
        </p>
      )}
      {problem === undefined ? null : (
        <p role="alert" className="kf-status kf-status-warning">
          {problem}
        </p>
      )}
      <button type="submit" className="kf-button">
        Save
      </button>
    </form>
  );
}
