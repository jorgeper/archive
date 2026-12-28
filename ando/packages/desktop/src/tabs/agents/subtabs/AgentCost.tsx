import { useEffect, useState } from 'react';
import type { AgentRecord } from '@ando/protocol';
import { turnsText } from '../../../components/session-cells.js';
import { formatCost, shortId } from '../../../model/format.js';
import type { DesktopModel } from '../../../model/model.js';
import type { DesktopSnapshot } from '../../../model/snapshot.js';

/**
 * This agent's `cost.summary` (its own snapshot slot, `agentCosts`; the Overview's every-agent `costs` is left
 * alone): the totals, a by-day list (`YYYY-MM-DD  $x.xx  n turns`) and a by-session list. Gated: on a supervisor
 * without `cost.summary` it shows the `unavailable.cost` reason and loads nothing.
 */
export function AgentCost({ agent, snapshot, model }: { agent: AgentRecord; snapshot: DesktopSnapshot; model: DesktopModel }) {
  const reason = snapshot.unavailable.cost;
  // The agent whose load finished (a failure or a deleted agent leaves the slot empty: `no cost data`, not loading).
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (reason !== undefined) return;
    let current = true;
    void model.loadAgentCosts(agent.id).finally(() => {
      if (current) setLoaded(agent.id);
    });
    return () => {
      current = false;
      void model.loadAgentCosts(null);
    };
  }, [agent.id, reason, model]);

  if (reason !== undefined) return <div className="empty">cost unavailable: {reason}</div>;
  const summary = snapshot.agentCosts?.agentId === agent.id ? snapshot.agentCosts.summary : null;
  if (summary === null) return <div className="empty">{loaded === agent.id ? 'no cost data' : 'loading…'}</div>;
  const task = (id: string): string => snapshot.allSessions.find((s) => s.id === id)?.task_objective ?? '';

  return (
    <div className="agent-cost">
      <div className="agent-subbar">
        <span>
          {formatCost(summary.total_usd)} total <span className="dim">· {formatCost(summary.today_usd)} today</span>
        </span>
      </div>
      <div className="agent-cost__cols">
        <section aria-label="By day">
          <h3 className="section-head__title agent-cost__title">By day</h3>
          {summary.by_day.length === 0 && <div className="dim">no priced turns</div>}
          {summary.by_day.map((d) => (
            <div key={d.day} className="agent-cost__line mono">{`${d.day}  ${formatCost(d.usd)}  ${turnsText(d.turns)}`}</div>
          ))}
        </section>
        <section aria-label="By session">
          <h3 className="section-head__title agent-cost__title">By session</h3>
          {summary.by_session.length === 0 && <div className="dim">no priced turns</div>}
          {summary.by_session.map((s) => (
            <div key={s.session_id} className="agent-cost__line mono" title={s.session_id}>
              {`${shortId(s.session_id)}  ${formatCost(s.usd)}  ${turnsText(s.turns)}`}
              <span className="dim"> {task(s.session_id)}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
