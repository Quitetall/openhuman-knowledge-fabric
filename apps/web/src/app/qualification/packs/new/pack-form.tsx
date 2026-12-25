'use client';

import Link from 'next/link';
import {
  cloneElement,
  startTransition,
  useActionState,
  useId,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import { roleWords } from '../../../../lib/auth/identity-label';
import { humanize } from '../../../../lib/vocabulary';
import { RecordPicker } from '../record-picker';
import { findRecords, packGesture } from './actions';
import {
  AUTHORITY_LABELS,
  CONSEQUENCE_LABELS,
  DRAFT_AUTHORITY_CLASSES,
  DRAFT_CLOSING,
  DRAFT_CONSEQUENCES,
  DRAFT_FORMATS,
  DRAFT_MODES,
  DRAFT_PARTS,
  DRAFT_STAGES,
  FORMAT_LABELS,
  MODE_LABELS,
  PART_LABELS,
  STAGE_LABELS,
  emptyPack,
  emptyRequirement,
  packDocument,
  packKey,
  problemSentences,
  removeRequirement,
  requirementKey,
  type AcceptedByKind,
  type PackDraft,
  type RequirementDraft,
} from './pack-model';
import type { PackFormState } from './state';

/** An approved pack a draft may include, as the API offered it. */
export interface IncludablePart {
  readonly ref: string;
  readonly title: string;
  readonly requirements: number;
}

/**
 * Drafting a qualification pack by choosing (ADR 0038; SAS §24A).
 *
 * The person writes the words — the pack's title, each requirement's outcome and what goes wrong
 * without it — and chooses everything else: roles from the API's list, shown in words; resources
 * and what a requirement applies to by searching and picking, each carried at the revision the
 * API read for it; the acts a requirement gates from those that can wait for a qualification;
 * what comes first from the other requirements on the form. Keys are derived and are shown only
 * under Technical details. The form spells the `kf-qualification-pack-v1` document from these and
 * sends it; it never shows it. Check runs the pack validator; Draft runs it again and, when it
 * finds nothing, dispatches `draft_qualification_pack`. Nothing here reads which role the person
 * holds.
 */
export function PackForm({
  gestureId,
  roles,
  parts,
  gatedActs,
}: {
  readonly gestureId: string;
  readonly roles: readonly string[];
  readonly parts: readonly IncludablePart[];
  readonly gatedActs: readonly string[];
}) {
  const [state, action, pending] = useActionState<PackFormState, FormData>(packGesture, {
    status: 'idle',
    gestureId,
  });
  const [draft, setDraft] = useState<PackDraft>(emptyPack);
  const document = useMemo(() => JSON.stringify(packDocument(draft)), [draft]);
  const set = (patch: Partial<PackDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setRequirement = (index: number, patch: Partial<RequirementDraft>) =>
    setDraft((d) => ({
      ...d,
      requirements: d.requirements.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    }));
  const derivedKey = packKey({ ...draft, key: '' });

  return (
    // noValidate: the pack validator, not the browser, says what is missing, in words; `required`
    // still tells assistive technology which fields are. Submitted by hand rather than through
    // `action`: React resets a form after an action, which would show every select at its first
    // option while the draft still held the person's choice.
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const data = new FormData(event.currentTarget, submitter);
        startTransition(() => action(data));
      }}
      className="kf-pack-form"
      aria-describedby="kf-pack-outcome"
      noValidate
    >
      <input type="hidden" name="document" value={document} />

      <fieldset className="kf-pack-fieldset" data-pack-fields>
        <legend className="kf-pack-legend">The pack</legend>
        <div className="kf-pack-grid">
          <Field label="Title" hint="What people see it called: Sales engineer, first month">
            <input
              className="kf-control"
              name="pack-title"
              required
              value={draft.title}
              onChange={(e) => set({ title: e.target.value })}
            />
          </Field>
          <Field label="Maintained by" hint="The people who keep this pack current">
            <RoleSelect
              name="pack-owner"
              roles={roles}
              value={draft.ownerRole}
              onChange={(ownerRole) => set({ ownerRole })}
            />
          </Field>
          <Field label="A person is qualified" hint="How a person's qualification closes">
            <select
              className="kf-control"
              name="pack-closing"
              value={draft.closing}
              onChange={(e) => set({ closing: e.target.value })}
            >
              {DRAFT_CLOSING.map((c) => (
                <option key={c} value={c}>
                  {c === 'on_evidence'
                    ? 'When every requirement is credited'
                    : 'When someone accepts them'}
                </option>
              ))}
            </select>
          </Field>
          {draft.closing === 'on_acceptance' ? (
            <Field label="Accepted by" hint="Who accepts a person once nothing is missing">
              <RoleSelect
                name="pack-acceptor"
                roles={roles}
                value={draft.acceptorRole}
                onChange={(acceptorRole) => set({ acceptorRole })}
              />
            </Field>
          ) : null}
        </div>
        {parts.length > 0 ? (
          <fieldset className="kf-pack-choices" data-pack-parts>
            <legend>Include what approved packs already require</legend>
            {parts.map((part) => {
              const chosen = draft.parts[part.ref];
              return (
                <div key={part.ref} className="kf-pack-choice">
                  <label className="kf-pack-check">
                    <input
                      type="checkbox"
                      checked={chosen !== undefined}
                      onChange={(e) => {
                        const next = { ...draft.parts };
                        if (e.target.checked) next[part.ref] = 'common';
                        else delete next[part.ref];
                        set({ parts: next });
                      }}
                    />
                    {part.title} ({part.requirements}{' '}
                    {part.requirements === 1 ? 'requirement' : 'requirements'})
                  </label>
                  {chosen !== undefined ? (
                    <select
                      className="kf-control"
                      aria-label={`${part.title}: included as`}
                      value={chosen}
                      onChange={(e) =>
                        set({ parts: { ...draft.parts, [part.ref]: e.target.value } })
                      }
                    >
                      {DRAFT_PARTS.map((p) => (
                        <option key={p} value={p}>
                          {PART_LABELS[p]}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              );
            })}
          </fieldset>
        ) : null}
      </fieldset>

      {draft.requirements.map((requirement, index) => (
        <RequirementFields
          key={index}
          draft={draft}
          index={index}
          requirement={requirement}
          roles={roles}
          gatedActs={gatedActs}
          onChange={(patch) => setRequirement(index, patch)}
          {...(draft.requirements.length > 1
            ? { onRemove: () => setDraft((d) => removeRequirement(d, index)) }
            : {})}
        />
      ))}
      <p>
        <button
          type="button"
          className="kf-button"
          onClick={() => set({ requirements: [...draft.requirements, emptyRequirement()] })}
        >
          Add a requirement
        </button>
      </p>

      <details className="kf-pack-more" data-technical>
        <summary>Technical details</summary>
        <p className="kf-footnote">
          The keys the Fabric stores this pack and its requirements under. They are made from the
          title; change one only to match a key your organization already uses.
        </p>
        <div className="kf-pack-grid">
          <Field label="Pack key">
            <input
              className="kf-control"
              name="pack-key"
              value={draft.key}
              placeholder={derivedKey}
              onChange={(e) => set({ key: e.target.value })}
            />
          </Field>
          {draft.requirements.map((r, i) => (
            <Field key={i} label={`Requirement ${String(i + 1)} key`}>
              <input
                className="kf-control"
                name={`requirement-key-${String(i)}`}
                value={r.key}
                placeholder={requirementKey(
                  { ...draft, requirements: draft.requirements.map((x) => ({ ...x, key: '' })) },
                  i,
                )}
                onChange={(e) => setRequirement(i, { key: e.target.value })}
              />
            </Field>
          ))}
        </div>
      </details>

      <div className="kf-action-controls kf-pack-actions">
        <button type="submit" name="intent" value="check" className="kf-button" disabled={pending}>
          Check
        </button>
        <button
          type="submit"
          name="intent"
          value="draft"
          className="kf-button kf-button-primary"
          disabled={pending}
        >
          {pending ? 'Working…' : 'Draft the pack'}
        </button>
      </div>
      <Outcome state={state} draft={draft} />
    </form>
  );
}

function RoleSelect({
  name,
  roles,
  value,
  onChange,
  id,
  ...aria
}: {
  readonly name: string;
  readonly roles: readonly string[];
  readonly value: string;
  readonly onChange: (role: string) => void;
  readonly id?: string;
  readonly 'aria-describedby'?: string;
}) {
  return (
    <select
      className="kf-control"
      name={name}
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...(id === undefined ? {} : { id })}
      {...aria}
    >
      <option value="">Choose…</option>
      {roles.map((r) => (
        <option key={r} value={r}>
          {roleWords(r)}
        </option>
      ))}
    </select>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactElement<{ id?: string; 'aria-describedby'?: string }>;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="kf-pack-field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        ...(hint === undefined ? {} : { 'aria-describedby': hintId }),
      })}
      {hint === undefined ? null : (
        <span id={hintId} className="kf-footnote">
          {hint}
        </span>
      )}
    </div>
  );
}

function toggle<T>(items: readonly T[], item: T, on: boolean): T[] {
  return on ? [...items.filter((x) => x !== item), item] : items.filter((x) => x !== item);
}

function RequirementFields({
  draft,
  index,
  requirement: r,
  roles,
  gatedActs,
  onChange,
  onRemove,
}: {
  readonly draft: PackDraft;
  readonly index: number;
  readonly requirement: RequirementDraft;
  readonly roles: readonly string[];
  readonly gatedActs: readonly string[];
  readonly onChange: (patch: Partial<RequirementDraft>) => void;
  readonly onRemove?: () => void;
}) {
  const n = index + 1;
  const others = draft.requirements
    .map((other, i) => ({ other, i }))
    .filter(({ i }) => i !== index);
  return (
    <fieldset className="kf-pack-fieldset" data-requirement={n}>
      <legend className="kf-pack-legend">Requirement {n}</legend>
      <Field label="What must be true" hint="An outcome, in plain words">
        <textarea
          className="kf-control"
          name={`outcome-${String(index)}`}
          rows={2}
          required
          value={r.outcome}
          onChange={(e) => onChange({ outcome: e.target.value })}
        />
      </Field>
      <div className="kf-pack-grid">
        <Field label="Stage">
          <select
            className="kf-control"
            value={r.stage}
            onChange={(e) => onChange({ stage: e.target.value })}
          >
            {DRAFT_STAGES.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABELS[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Evidence that counts">
          <select
            className="kf-control"
            value={r.evidenceMode}
            onChange={(e) => onChange({ evidenceMode: e.target.value })}
          >
            {DRAFT_MODES.map((m) => (
              <option key={m} value={m}>
                {MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Accepted by">
          <select
            className="kf-control"
            value={r.acceptedByKind}
            onChange={(e) => onChange({ acceptedByKind: e.target.value as AcceptedByKind })}
          >
            <option value="self">The person themself</option>
            <option value="contact">Their contact</option>
            <option value="role">People in a role</option>
          </select>
        </Field>
        {r.acceptedByKind === 'role' ? (
          <Field label="Which role accepts it">
            <RoleSelect
              name={`accepted-role-${String(index)}`}
              roles={roles}
              value={r.acceptedByRole}
              onChange={(acceptedByRole) => onChange({ acceptedByRole })}
            />
          </Field>
        ) : null}
        <Field label="Whose part it is">
          <select
            className="kf-control"
            value={r.part}
            onChange={(e) => onChange({ part: e.target.value })}
          >
            {DRAFT_PARTS.map((p) => (
              <option key={p} value={p}>
                {PART_LABELS[p]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <label className="kf-pack-check">
        <input
          type="checkbox"
          checked={r.mandatory}
          onChange={(e) => onChange({ mandatory: e.target.checked })}
        />
        Mandatory: a person is not qualified without it
      </label>
      <div className="kf-pack-grid">
        <Field label="Without it, work would be">
          <select
            className="kf-control"
            value={r.consequenceKind}
            onChange={(e) => onChange({ consequenceKind: e.target.value })}
          >
            {DRAFT_CONSEQUENCES.map((c) => (
              <option key={c} value={c}>
                {CONSEQUENCE_LABELS[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Because" hint="What goes wrong if it is not true">
          <input
            className="kf-control"
            name={`consequence-${String(index)}`}
            value={r.consequenceStatement}
            onChange={(e) => onChange({ consequenceStatement: e.target.value })}
          />
        </Field>
      </div>

      <section className="kf-pack-choices" data-resources>
        <h3 className="kf-pack-subhead">Resources</h3>
        <p className="kf-footnote">
          What the person reads, finds or uses. Find each and add it: it is referenced at the
          revision it has now, and nothing is copied.
        </p>
        {r.resources.length > 0 ? (
          <ul className="kf-pack-picked">
            {r.resources.map((resource, ri) => (
              <li key={resource.id} data-resource>
                <span className="kf-pack-picked-title">
                  {resource.title} <span className="kf-footnote">revision {resource.revision}</span>
                </span>
                <select
                  className="kf-control"
                  aria-label={`${resource.title}: how it is used`}
                  value={resource.authorityClass}
                  onChange={(e) =>
                    onChange({
                      resources: r.resources.map((x, i) =>
                        i === ri ? { ...x, authorityClass: e.target.value } : x,
                      ),
                    })
                  }
                >
                  {DRAFT_AUTHORITY_CLASSES.map((a) => (
                    <option key={a} value={a}>
                      {AUTHORITY_LABELS[a]}
                    </option>
                  ))}
                </select>
                <input
                  className="kf-control"
                  aria-label={`${resource.title}: shown as`}
                  placeholder="Shown as (optional)"
                  value={resource.label}
                  onChange={(e) =>
                    onChange({
                      resources: r.resources.map((x, i) =>
                        i === ri ? { ...x, label: e.target.value } : x,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  className="kf-button"
                  onClick={() => onChange({ resources: r.resources.filter((_, i) => i !== ri) })}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <RecordPicker
          label={`Find a resource for requirement ${String(n)}`}
          action="Add"
          find={findRecords}
          exclude={r.resources.map((x) => x.id)}
          onPick={(found) =>
            onChange({
              resources: [
                ...r.resources,
                {
                  id: found.id,
                  title: found.title,
                  revision: found.revision,
                  authorityClass: 'normative',
                  label: '',
                },
              ],
            })
          }
        />
      </section>

      <section className="kf-pack-choices" data-scope>
        <h3 className="kf-pack-subhead">Applies to</h3>
        {r.scope === null ? (
          <p data-scope-chosen="organization">The whole organization</p>
        ) : (
          <p data-scope-chosen="record">
            {r.scope.title}{' '}
            <button type="button" className="kf-button" onClick={() => onChange({ scope: null })}>
              The whole organization instead
            </button>
          </p>
        )}
        <RecordPicker
          label={`Find what requirement ${String(n)} applies to`}
          action="Choose"
          find={findRecords}
          exclude={r.scope === null ? [] : [r.scope.id]}
          onPick={(found) => onChange({ scope: { id: found.id, title: found.title } })}
        />
      </section>

      {others.length > 0 ? (
        <fieldset className="kf-pack-choices" data-prerequisites>
          <legend>Comes after</legend>
          {others.map(({ other, i }) => (
            <label key={i} className="kf-pack-check">
              <input
                type="checkbox"
                checked={r.prerequisites.includes(i)}
                onChange={(e) =>
                  onChange({ prerequisites: toggle(r.prerequisites, i, e.target.checked) })
                }
              />
              Requirement {i + 1}
              {other.outcome.trim() === '' ? '' : `: ${other.outcome.trim()}`}
            </label>
          ))}
        </fieldset>
      ) : null}

      {gatedActs.length > 0 ? (
        <fieldset className="kf-pack-choices" data-gates>
          <legend>Until it is met, the person may not</legend>
          {gatedActs.map((a) => (
            <label key={a} className="kf-pack-check">
              <input
                type="checkbox"
                checked={r.gates.includes(a)}
                onChange={(e) => onChange({ gates: toggle(r.gates, a, e.target.checked) })}
              />
              {humanize(a)}
            </label>
          ))}
        </fieldset>
      ) : null}

      <fieldset className="kf-pack-choices" data-formats>
        <legend>Help can be given by</legend>
        {DRAFT_FORMATS.map((f) => (
          <label key={f} className="kf-pack-check">
            <input
              type="checkbox"
              checked={r.formats.includes(f)}
              onChange={(e) => onChange({ formats: toggle(r.formats, f, e.target.checked) })}
            />
            {FORMAT_LABELS[f]}
          </label>
        ))}
      </fieldset>

      {onRemove === undefined ? null : (
        <p>
          <button type="button" className="kf-button" onClick={onRemove}>
            Remove requirement {n}
          </button>
        </p>
      )}
    </fieldset>
  );
}

function Outcome({ state, draft }: { readonly state: PackFormState; readonly draft: PackDraft }) {
  const sentences = state.status === 'problems' ? problemSentences(state.problems, draft) : [];
  switch (state.status) {
    case 'idle':
      return <div id="kf-pack-outcome" aria-live="polite" />;
    case 'checked':
      return (
        <p id="kf-pack-outcome" role="status" className="kf-status kf-status-success">
          Nothing to fix. The Fabric checks again when it is drafted, with what only the record
          knows: the roles, the acts and each resource at its revision.
        </p>
      );
    case 'problems':
      return (
        <section id="kf-pack-outcome" role="alert" className="kf-status kf-status-error">
          <p className="kf-pack-problem-head">
            Not drafted: {sentences.length} {sentences.length === 1 ? 'thing' : 'things'} to fix.
            Nothing was sent.
          </p>
          <ul className="kf-pack-problems">
            {sentences.map((p, i) => (
              <li key={i} data-problem={p.code}>
                <strong>{p.where}</strong> {p.what}
              </li>
            ))}
          </ul>
          <details className="kf-pack-more">
            <summary>Technical details</summary>
            <ul className="kf-pack-problems">
              {state.problems.map((p, i) => (
                <li key={i}>
                  <code>{p.path}</code> {p.message}
                </li>
              ))}
            </ul>
          </details>
        </section>
      );
    case 'refused':
      return (
        <p id="kf-pack-outcome" role="alert" className="kf-status kf-status-error">
          Not drafted. {state.message}
        </p>
      );
    case 'drafted':
      return (
        <section
          id="kf-pack-outcome"
          role="status"
          className="kf-status kf-status-success"
          data-pack={state.packId}
        >
          <p>
            {state.replayed ? 'Already drafted: this was the same press.' : 'Drafted.'} It is a
            draft until another person with the authority to approve packs approves it; nobody is
            assigned it before then.{' '}
            <Link href={`/qualification/packs/${encodeURIComponent(state.packId)}`}>
              Review the pack
            </Link>
          </p>
        </section>
      );
  }
}
