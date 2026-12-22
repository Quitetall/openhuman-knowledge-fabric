import { formatState, stateTone, type StateTone } from '@kf/ui';

/** Each tone's class in globals.css, which colours it from the design tokens, light and dark. */
const TONE: Record<StateTone, string> = {
  draft: 'kf-badge-draft',
  active: 'kf-badge-active',
  awaiting: 'kf-badge-awaiting',
  terminal: 'kf-badge-terminal',
};

export function Badge({ state }: { readonly state: string }) {
  return <span className={`kf-badge ${TONE[stateTone(state)]}`}>{formatState(state)}</span>;
}
