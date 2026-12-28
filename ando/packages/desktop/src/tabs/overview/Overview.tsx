import type { ReactNode } from 'react';
import { findAction, runAction } from '../../actions/registry.js';
import { cls } from '../../components/cls.js';
import { sessionCounts } from '../../components/session-cells.js';
import { SplitPane } from '../../components/SplitPane.js';
import { useSessionsClock } from '../../hooks/useNow.js';
import { age } from '../../model/format.js';
import type { FeedFilter } from '../../model/snapshot.js';
import type { TabProps } from '../types.js';
import { AgentsTable } from './AgentsTable.js';
import { Feed } from './Feed.js';
import { byAge, NeedsYou } from './NeedsYou.js';
import { SessionsTable } from './SessionsTable.js';

/** What every Overview section gets: the tab's props and the clock its ages read. */
export type SectionProps = TabProps & { now: number };

export type FilterOption<V extends string> = { value: V; label: string };

/** One-of-n filter chips (`aria-pressed`; none is pressed when `value` is not among them); a click calls `onChange`. */
export function FilterChips<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<FilterOption<V>>;
  value: V;
  onChange(v: V): void;
}) {
  return (
    <div className="filter-chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={cls('filter-chip', o.value === value && 'is-on')} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A section's 26px header: the small-caps title, its filter chips, and on the right a summary and the creation link. */
export function SectionHeader({ title, chips, right }: { title: string; chips?: ReactNode; right?: ReactNode }) {
  return (
    <div className="section-head">
      <h5 className="section-head__title">{title}</h5>
      {chips}
      {right !== undefined && <div className="section-head__right">{right}</div>}
    </div>
  );
}

/** The accent text link a section header ends with (`+ New session`, `+ New agent`). */
export function HeaderLink({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <button type="button" className="section-head__link" onClick={onClick}>
      {label}
    </button>
  );
}

const FEED_FILTERS: Array<FilterOption<FeedFilter>> = [
  { value: 'all', label: 'All' },
  { value: 'needs-you', label: 'Needs you' },
  { value: 'errors', label: 'Errors' },
];

/**
 * The first screen (spec §4.1): needs-you, sessions and agents stacked on the left, the live activity feed on the
 * right. The clock ticks every second while a session runs or a request is under a minute old, else every minute
 * (`useSessionsClock`).
 */
export function Overview(props: TabProps) {
  const { snapshot, model, ctx } = props;
  const now = useSessionsClock(snapshot);
  const section = { ...props, now };
  const run = (id: string): void => void runAction(findAction(id), ctx());

  const requests = [...snapshot.inbox].sort(byAge);
  const oldest = requests[0];
  const counts = sessionCounts(snapshot.allSessions);

  return (
    <SplitPane id="overview" initial={0.68}>
      {[
        <div key="left" className="overview">
          <section className="overview__section">
            <SectionHeader title="Needs you" right={oldest === undefined ? undefined : `${requests.length} · oldest ${age(oldest.created_at, now)}`} />
            <NeedsYou {...section} requests={requests} />
          </section>
          <section className="overview__section">
            <SectionHeader
              title="Sessions"
              chips={
                <FilterChips
                  label="Session filter"
                  value={snapshot.sessionFilter}
                  options={[
                    { value: 'active', label: `Active ${counts.active}` },
                    { value: 'done', label: `Done ${counts.done}` },
                  ]}
                  onChange={(f) => model.setSessionFilter(f)}
                />
              }
              right={<HeaderLink label="+ New session" onClick={() => run('sessions.new')} />}
            />
            <SessionsTable {...section} />
          </section>
          <section className="overview__section">
            <SectionHeader
              title="Agents"
              right={
                <>
                  {snapshot.agents.length} · <HeaderLink label="+ New agent" onClick={() => run('agents.new')} />
                </>
              }
            />
            <AgentsTable {...section} />
          </section>
        </div>,
        <section key="feed" className="overview__section">
          <SectionHeader
            title="Live activity"
            chips={<FilterChips label="Activity filter" options={FEED_FILTERS} value={snapshot.feedFilter} onChange={(f) => model.setFeedFilter(f)} />}
            right={
              <button
                type="button"
                className="section-head__icon"
                aria-label={snapshot.feedPaused ? 'Resume live activity' : 'Pause live activity'}
                title={snapshot.feedPaused ? 'Resume' : 'Pause'}
                onClick={() => run('ui.pauseFeed')}
              >
                {snapshot.feedPaused ? '▶' : '⏸'}
              </button>
            }
          />
          <Feed {...section} />
        </section>,
      ]}
    </SplitPane>
  );
}
