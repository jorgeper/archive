import { toneClass } from '../../components/session-cells.js';
import { type EventLine, eventLine } from '../../model/event-line.js';
import { filterFeed } from '../../model/feed.js';
import { clockTime } from '../../model/format.js';
import type { FeedEntry } from '../../model/snapshot.js';
import type { SectionProps } from './Overview.js';


type Row = { entry: FeedEntry; line: EventLine };

/**
 * Live activity: the cross-session feed under the header's filter, newest first, monospace 11px: time dim, agent,
 * the event line in its tone (input requests waiting, errors failed) with its detail dim. While paused the model
 * holds new entries back (and adds them on resume), so this shows what it has. A click on a row opens its session
 * on the Sessions tab.
 */
export function Feed({ snapshot, ui }: SectionProps) {
  const rows: Row[] = [];
  for (const entry of filterFeed(snapshot.feed, snapshot.feedFilter)) {
    const line = eventLine(entry.ev, { deltas: 'skip' });
    if (line !== null) rows.unshift({ entry, line });
  }
  if (rows.length === 0) return <div className="empty">no activity yet</div>;
  return (
    <table className="table feed mono" aria-label="Live activity">
      <tbody>
        {rows.map(({ entry: { ev, agent }, line }) => (
          <tr key={ev.id} className="table__row feed__row" onClick={() => ui.goTo('sessions', ev.session_id)}>
            <td className="cell-time dim">{clockTime(ev.ts)}</td>
            <td className="cell-agent">{agent}</td>
            <td className="cell-grow">
              <span className={toneClass(line.tone)}>{[line.icon, line.text.split('\n')[0]?.trim() ?? ''].filter((s) => s !== '').join(' ')}</span>
              {line.detail !== undefined && <span className="dim"> {line.detail}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
