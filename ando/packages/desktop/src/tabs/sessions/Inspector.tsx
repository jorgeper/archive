import { useEffect, useRef, type ReactNode } from 'react';
import type { InputRequest, PermissionPrompt, SessionListItem, TurnRecord } from '@ando/protocol';
import { abbreviateHome, age, clockTime, formatCost } from '../../model/format.js';
import { stateClass, type Focused } from '../../model/snapshot.js';

const TOKEN_FIELDS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

/** The tokens a turn's `usage` counts (input, output and both cache fields); 0 when unknown. */
export function tokensOf(usage: unknown): number {
  if (typeof usage !== 'object' || usage === null) return 0;
  const u = usage as Record<string, unknown>;
  return TOKEN_FIELDS.reduce((sum, k) => {
    const v = u[k];
    return sum + (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  }, 0);
}

/** `950 tok`, `48k tok`, `1.2M tok`. */
const tokensText = (n: number): string => (n < 1000 ? `${n} tok` : n < 1_000_000 ? `${Math.round(n / 1000)}k tok` : `${(n / 1_000_000).toFixed(1)}M tok`);

/** A finished turn's length: `48s`, `2m`, `1h 5m`. */
function duration(t: TurnRecord): string {
  if (t.ended_at === null) return '';
  const s = Math.max(0, Math.round((Date.parse(t.ended_at) - Date.parse(t.started_at)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The status word and its state colour; the active turn reads `waiting` while the session waits for you. */
function turnStatus(t: TurnRecord, waiting: boolean): { word: string; className?: string } {
  switch (t.status) {
    case 'active':
      return waiting ? { word: 'waiting', className: 'state-waiting' } : { word: 'running', className: 'state-running' };
    case 'error':
      return { word: 'error', className: 'state-failed' };
    case 'interrupted':
      return { word: 'interrupted', className: 'state-idle' };
    case 'success':
      return { word: 'success' };
  }
}

function Fact({ k, children, className }: { k: string; children: ReactNode; className?: string }) {
  return (
    <>
      <span className="inspector__k dim">{k}</span>
      <span className={className}>{children}</span>
    </>
  );
}

/** `1 permission · Bash`, `2 questions`: one line per kind, permissions with their tools dim. */
function pendingLines(requests: readonly InputRequest[]): Array<{ kind: string; text: string; detail: string }> {
  const kinds = [...new Set(requests.map((r) => r.kind))];
  return kinds.map((kind) => {
    const of = requests.filter((r) => r.kind === kind);
    const tools = kind === 'permission' ? [...new Set(of.map((r) => (r.prompt as PermissionPrompt).tool_name))].join(', ') : '';
    return { kind, text: `${of.length} ${kind}${of.length === 1 ? '' : 's'}`, detail: tools };
  });
}

export type InspectorProps = {
  item: SessionListItem;
  focused: Focused | null;
  /** The session's pending requests, oldest first. */
  requests: readonly InputRequest[];
  now: number;
  /** `model.loadTurns`: called when the inspector opens and on each new `turn.*` event. */
  loadTurns(): void;
};

/**
 * The 230px column beside the log: Session (from `session show`: id, agent, state, workspace, harness, model,
 * started, cost and the turns' tokens), Turns (newest first: number, time, status word in its colour, duration,
 * cost), Skills in play (the session's pinned skills, drift as `(modified)` / `(missing)` in the waiting colour) and
 * Pending (count and kinds).
 */
export function Inspector({ item, focused, requests, now, loadTurns }: InspectorProps) {
  const load = useRef(loadTurns);
  load.current = loadTurns;
  const events = focused?.events ?? [];
  let lastTurnEvent = '';
  for (let i = events.length - 1; i >= 0 && lastTurnEvent === ''; i--) if (events[i]?.type.startsWith('turn.')) lastTurnEvent = events[i]?.id ?? '';
  const focusedId = focused?.sessionId ?? null;
  useEffect(() => {
    if (focusedId !== null) load.current();
  }, [focusedId, lastTurnEvent]);

  const show = focused?.show ?? null;
  const session = show?.session ?? item;
  const state = stateClass(item);
  const turns = [...(focused?.turns ?? [])].sort((a, b) => (a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : 0));
  const tokens = turns.reduce((sum, t) => sum + tokensOf(t.usage), 0);
  const skills = show?.snapshot.skills.map((s) => s.name) ?? [];
  const drift = new Map((show?.skill_drift ?? []).map((d) => [d.name, d.actual === null ? '(missing)' : '(modified)']));
  const inPlay = [...skills, ...[...drift.keys()].filter((n) => !skills.includes(n))];

  return (
    <aside className="inspector" aria-label="Session info">
      <h6 className="inspector__title">Session</h6>
      <div className="inspector__kv">
        <Fact k="id">{item.id}</Fact>
        <Fact k="agent">{item.agent_name}</Fact>
        <Fact k="state" className={`state-${state}`}>
          {item.execution_state}
        </Fact>
        <Fact k="workspace">{abbreviateHome(session.workspace)}</Fact>
        <Fact k="harness">{session.harness}</Fact>
        <Fact k="model">{session.model}</Fact>
        <Fact k="started">
          {clockTime(item.created_at, false)} · {age(item.created_at, now)} ago
        </Fact>
        <Fact k="cost">{[formatCost(item.cost_usd), tokens > 0 ? tokensText(tokens) : null].filter((p) => p !== null).join(' · ')}</Fact>
      </div>

      <h6 className="inspector__title">{focused?.turns == null ? 'Turns' : `Turns · ${turns.length}`}</h6>
      {focused?.turns == null ? (
        <div className="dim">loading…</div>
      ) : turns.length === 0 ? (
        <div className="dim">none yet</div>
      ) : (
        turns
          .map((t, i) => ({ t, n: i + 1 }))
          .reverse()
          .map(({ t, n }) => {
            const status = turnStatus(t, state === 'waiting');
            const d = duration(t);
            return (
              <div key={t.id} className="inspector__turn">
                <b>{n}</b>
                <span>{clockTime(t.started_at)}</span>
                <span className={status.className}>{status.word}</span>
                {d !== '' && <span>{d}</span>}
                {(t.attachments?.length ?? 0) > 0 && <span title={t.attachments.map((a) => a.name).join(', ')}>🖼 {t.attachments.length}</span>}
                {t.cost_usd !== null && <span className="inspector__turn-cost">{formatCost(t.cost_usd)}</span>}
              </div>
            );
          })
      )}

      <h6 className="inspector__title">Skills in play</h6>
      {inPlay.length === 0 ? (
        <div className="dim">{show === null ? '—' : 'none'}</div>
      ) : (
        <div className="inspector__skills">
          {inPlay.map((name, i) => (
            <span key={name}>
              {i > 0 && <span className="dim"> · </span>}
              <span className="inspector__skill">
                {name}
                {drift.has(name) && <span className="state-waiting"> {drift.get(name)}</span>}
              </span>
            </span>
          ))}
        </div>
      )}
      {show !== null && drift.size === 0 && <div className="inspector__note dim">skill drift: none</div>}

      <h6 className="inspector__title">Pending</h6>
      {requests.length === 0 ? (
        <div className="dim">none</div>
      ) : (
        pendingLines(requests).map((p) => (
          <div key={p.kind} className="inspector__pending">
            {p.text}
            {p.detail !== '' && <span className="dim"> · {p.detail}</span>}
          </div>
        ))
      )}
    </aside>
  );
}
