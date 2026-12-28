import type { ReactNode } from 'react';
import { enabledOf, findAction, labelOf, runAction, type ActionContext } from '../actions/registry.js';
import { cls } from '../components/cls.js';

/** A header button running a registry action; disabled with the action's reason when it cannot run. */
export function ActionButton({ id, ctx, label, primary = false, danger = false }: { id: string; ctx: ActionContext; label?: string; primary?: boolean; danger?: boolean }) {
  const action = findAction(id);
  const enabled = enabledOf(action, ctx);
  const text = label ?? labelOf(action, ctx);
  return (
    <button
      type="button"
      className={cls('btn btn--sm', primary && 'btn--primary', danger && 'danger')}
      disabled={enabled !== true}
      title={enabled === true ? undefined : enabled}
      onClick={() => void runAction(action, ctx)}
    >
      {text}
    </button>
  );
}

/** The detail pane's header: the name, a dim line, then the action buttons on the right. */
export function DetailHead({ name, meta, children }: { name: string; meta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="small-head">
      <h2 className="small-head__name">{name}</h2>
      {meta !== undefined && <span className="small-head__meta dim">{meta}</span>}
      <span className="small-head__actions">{children}</span>
    </div>
  );
}

/** One `label  value` line of a detail pane. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="small-field">
      <span className="small-field__label dim">{label}</span>
      <span className="small-field__value">{children}</span>
    </div>
  );
}
