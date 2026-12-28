import type { AndoEvent, AuthPrompt, InputRequest, SessionListItem } from '@ando/protocol';
import { enabledOf, findAction, runAction, type Action, type ActionContext } from '../../actions/registry.js';
import { cls } from '../../components/cls.js';
import { ageCell, isLiveState } from '../../components/session-cells.js';
import { StateDot } from '../../components/StateDot.js';
import type { Point } from '../../components/Table.js';
import { useLocalStorage } from '../../hooks/useLocalStorage.js';
import { useReducedMotion } from '../../hooks/useReducedMotion.js';
import { useUiSlots } from '../../hooks/useUiSlots.js';
import { formatCost, shortId } from '../../model/format.js';
import { stateClass } from '../../model/snapshot.js';
import { byAge } from '../overview/NeedsYou.js';
import type { TabProps } from '../types.js';
import { ActivityBar } from './ActivityBar.js';
import { Composer } from './Composer.js';
import { Inspector } from './Inspector.js';
import { Log } from './Log.js';
import { PermissionCard } from './PermissionCard.js';
import { QuestionCard } from './QuestionCard.js';
import { Ribbon } from './Ribbon.js';
import { runComposed } from './slash.js';

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
/** One empty log for a session not focused yet (a stable reference keeps the log's memo). */
const NO_EVENTS: readonly AndoEvent[] = [];

/** The session's state in words, as the title row says it. */
function stateWords(item: SessionListItem): string {
  if (item.task_status === 'completed') return 'task completed';
  if (stateClass(item) === 'waiting') return 'waiting for you';
  return item.execution_state.replace(/_/g, ' ');
}

const below = (el: Element): Point => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom };
};

/** A title-row button running a registry action; disabled with the action's reason when it cannot run. */
function ActionButton({ action, ctx, label }: { action: Action; ctx: ActionContext; label: string }) {
  const enabled = enabledOf(action, ctx);
  return (
    <button
      type="button"
      className={cls('btn btn--sm', action.danger === true && 'danger')}
      disabled={enabled !== true}
      title={enabled === true ? undefined : enabled}
      onClick={() => void runAction(action, ctx)}
    >
      {label}
    </button>
  );
}

/**
 * The 34px title row: a spinner while running (a dot otherwise, glowing while waiting; still with reduced motion),
 * the agent (600), the task, dim `id · state words · [turn n ·] elapsed · cost`, and on the right `Interrupt`,
 * `Stop` and `⋯` (the session menu).
 */
function TitleRow({ item, now, ctx, reduced, onMenu }: { item: SessionListItem; now: number; ctx: ActionContext; reduced: boolean; onMenu: TabProps['onMenu'] }) {
  const state = stateClass(item);
  const running = state === 'running';
  const a = ageCell(item, now);
  return (
    <div className="session-title">
      {running && !reduced ? <span className="spin state-running is-live" aria-hidden="true" /> : <StateDot state={state} live={!reduced && isLiveState(state)} />}
      <span className="session-title__agent">{item.agent_name}</span>
      <span className="session-title__task">{item.task_objective}</span>
      <span className="session-title__meta dim" title={item.id}>
        {shortId(item.id)} · <span className={`state-${state}`}>{stateWords(item)}</span>
        {running && ` · turn ${item.turn_count}`} · <span className={a.className}>{a.text}</span> · {formatCost(item.cost_usd)}
      </span>
      <span className="session-title__actions">
        <ActionButton action={findAction('sessions.interrupt')} ctx={ctx} label="Interrupt" />
        <ActionButton action={findAction('sessions.stop')} ctx={ctx} label="Stop" />
        <button type="button" className="btn btn--sm" aria-label="Session actions" onClick={(e) => onMenu('session', item.id, below(e.currentTarget))}>
          ⋯
        </button>
      </span>
    </div>
  );
}

/** An auth request: what the runtime says, and its instructions (answered outside the app). */
function AuthCard({ request }: { request: InputRequest }) {
  const p = request.prompt as AuthPrompt;
  return (
    <div className="input-card" role="group" aria-label="auth">
      <div className="input-card__head">
        <span className="state-waiting">? auth</span>
        <span>{p.message}</span>
      </div>
      {p.instructions !== '' && <pre className="input-card__pre">{p.instructions}</pre>}
    </div>
  );
}

/**
 * The selected session (spec §4.2): title row, ribbon, the live log, its pending input cards (oldest first), the
 * activity bar and the composer, with the inspector as a collapsible 230px column (`Mod+I` / Show info; the open
 * state persists as `ando.inspector`).
 */
export function SessionDetail({ snapshot, model, ctx, onMenu, now }: TabProps & { now: number }) {
  const [open, setOpen] = useLocalStorage<boolean>('ando.inspector', true, isBool);
  useUiSlots({ toggleInspector: () => setOpen(!open) });
  const reduced = useReducedMotion();

  const id = snapshot.selected.sessions;
  const item = id === null ? undefined : (snapshot.allSessions.find((s) => s.id === id) ?? snapshot.sessions.find((s) => s.id === id));
  if (item === undefined) return <div className="empty">no session selected</div>;

  const focused = snapshot.focused?.sessionId === item.id ? snapshot.focused : null;
  const requests = snapshot.inbox.filter((r) => r.session_id === item.id).sort(byAge);
  const running = stateClass(item) === 'running';
  const readOnly = focused?.readOnly ?? null;
  const c = ctx(item.id);
  const respond = (r: InputRequest, response: Parameters<typeof model.respond>[1]): Promise<boolean> => model.respond(r, response);

  return (
    <div className={cls('session-detail', open && 'has-inspector')}>
      <div className="session-main">
        <TitleRow item={item} now={now} ctx={c} reduced={reduced} onMenu={onMenu} />
        <Ribbon live={running} />
        <Log key={`log:${item.id}`} events={focused?.events ?? NO_EVENTS} thinking={running} reduced={reduced} />
        {requests.length > 0 && (
          <div className="session-cards">
            {requests.map((r, i) => {
              const props = { request: r, now, readOnly: readOnly !== null, first: i === 0, onRespond: respond };
              if (r.kind === 'permission') return <PermissionCard key={r.id} {...props} />;
              if (r.kind === 'question') return <QuestionCard key={r.id} {...props} />;
              return <AuthCard key={r.id} request={r} />;
            })}
          </div>
        )}
        <ActivityBar live={running} />
        <Composer
          key={`composer:${item.id}`}
          agent={item.agent_name}
          busy={running}
          readOnly={readOnly}
          commands={focused?.show?.runtime?.slash_commands ?? []}
          onRun={(cmd) => runComposed(cmd, ctx(item.id))}
          onReject={(message) => ctx(item.id).ui.toast('err', message)}
        />
      </div>
      {open && <Inspector item={item} focused={focused} requests={requests} now={now} loadTurns={() => void model.loadTurns()} />}
    </div>
  );
}
