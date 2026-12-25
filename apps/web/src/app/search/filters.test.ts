import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KIND_CHOICES, STATES_BY_KIND, stateChoices } from './filters';

interface Machine {
  readonly initial: string;
  readonly terminal: readonly string[];
  readonly transitions: readonly (readonly [string, string, string])[];
}

const machines = (
  JSON.parse(
    readFileSync(
      new URL(
        '../../../../../generated/state-machines/knowledge-fabric.state-machines.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { machines: Record<string, Machine> }
).machines;

describe('search filters are choices, in words', () => {
  it('offers every state of every kind the generated state machines declare, and no other', () => {
    expect(Object.keys(machines).length).toBeGreaterThan(20);
    expect(Object.keys(STATES_BY_KIND).sort()).toEqual(Object.keys(machines).sort());
    for (const [kind, machine] of Object.entries(machines)) {
      const declared = new Set([
        machine.initial,
        ...machine.terminal,
        ...machine.transitions.flatMap(([from, to]) => [from, to]),
      ]);
      expect([...(STATES_BY_KIND[kind] ?? [])].sort(), kind).toEqual([...declared].sort());
    }
  });

  it('labels every kind and state in words, never by its code', () => {
    const labels = [...KIND_CHOICES, ...stateChoices(undefined)].map((c) => c.label);
    expect(labels.length).toBeGreaterThan(100);
    for (const label of labels) expect(label, label).not.toMatch(/_/);
    expect(KIND_CHOICES.find((c) => c.value === 'controlled_document')?.label).toBe(
      'Controlled Document',
    );
    expect(stateChoices(['capa']).map((c) => c.label)).toEqual([
      'Cancelled',
      'Closed',
      'Effectiveness check',
      'Implementing',
      'Open',
      'Plan approved',
    ]);
  });

  it('keeps a chosen state on offer even when the chosen kind has no such state', () => {
    expect(stateChoices(['capa'], ['effective']).map((c) => c.value)).toContain('effective');
  });
});
