import type { CostSummary } from '@ando/protocol';
import type { Database } from '../db/database.js';

/**
 * Sums priced turns (`cost_usd IS NOT NULL`), optionally for one agent. Days are SQLite `date()` of `started_at`
 * shifted by `utcOffsetMinutes`, so they fall on the caller's local calendar.
 */
export function costSummary(db: Database, opts: { agentId: string | null; utcOffsetMinutes: number }): CostSummary {
  const agent = opts.agentId;
  const shift = `${opts.utcOffsetMinutes >= 0 ? '+' : ''}${opts.utcOffsetMinutes} minutes`;
  const from = `FROM turns t JOIN sessions s ON s.id = t.session_id
    WHERE t.cost_usd IS NOT NULL AND (@agent IS NULL OR s.agent_id = @agent)`;
  const all = <T>(sql: string, params: Record<string, unknown>): T[] => db.raw.prepare(sql).all(params) as T[];
  const usd = (sql: string, params: Record<string, unknown>): number => all<{ usd: number }>(sql, params)[0]?.usd ?? 0;
  return {
    total_usd: usd(`SELECT COALESCE(SUM(t.cost_usd), 0) AS usd ${from}`, { agent }),
    today_usd: usd(`SELECT COALESCE(SUM(t.cost_usd), 0) AS usd ${from} AND date(t.started_at, @shift) = date('now', @shift)`, {
      agent,
      shift,
    }),
    by_day: all(
      `SELECT date(t.started_at, @shift) AS day, SUM(t.cost_usd) AS usd, COUNT(*) AS turns ${from}
       GROUP BY day ORDER BY day DESC LIMIT 90`,
      { agent, shift },
    ),
    by_session: all(
      `SELECT t.session_id, s.agent_id, SUM(t.cost_usd) AS usd, COUNT(*) AS turns ${from}
       GROUP BY t.session_id ORDER BY usd DESC, t.session_id`,
      { agent },
    ),
    // With MAX() in the select list SQLite takes the bare agent_name from the newest session row (an agent may be renamed).
    by_agent: all<{ agent_id: string; agent_name: string; usd: number; newest: string }>(
      `SELECT s.agent_id, s.agent_name, SUM(t.cost_usd) AS usd, MAX(s.created_at) AS newest ${from}
       GROUP BY s.agent_id ORDER BY usd DESC, s.agent_id`,
      { agent },
    ).map(({ agent_id, agent_name, usd: total }) => ({ agent_id, agent_name, usd: total })),
  };
}
