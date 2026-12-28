import type { DesktopSnapshot } from '../model/snapshot.js';
import { formatCost } from '../model/format.js';
import { cls } from './cls.js';

/** `N running · M need you · K agents · $X today` (`1 agent`): running green and need-you yellow while non-zero; an unknown cost dim. */
export function Stats({ totals }: { totals: DesktopSnapshot['totals'] }) {
  const { running, needsYou, agents, todayUsd } = totals;
  return (
    <div className="stats">
      <span className={cls('stat-num stat-running', running > 0 && 'state-running')}>{running}</span>
      {' running · '}
      <span className={cls('stat-num stat-need', needsYou > 0 && 'state-waiting')}>{needsYou}</span>
      {' need you · '}
      <span className="stat-num stat-agents">{agents}</span>
      {agents === 1 ? ' agent · ' : ' agents · '}
      {todayUsd === null ? <span className="stat-cost dim">$—</span> : <span className="stat-num stat-cost">{formatCost(todayUsd)}</span>}
      {' today'}
    </div>
  );
}
