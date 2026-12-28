import type { FeedEntry, FeedFilter } from './snapshot.js';

/** The feed keeps the newest 500 entries (also the `events.recent` seed size). */
export const FEED_CAP = 500;

const isError = ({ ev }: FeedEntry): boolean =>
  (ev.type === 'turn.completed' && ev.payload['status'] === 'error') ||
  ev.type === 'session.failed' ||
  ev.type === 'session.recovery_required' ||
  (ev.type === 'tool.completed' && ev.payload['is_error'] === true);

/** `needs-you`: input requests; `errors`: failed turns, failed sessions, recovery required, tool errors. */
export function filterFeed(entries: FeedEntry[], filter: FeedFilter): FeedEntry[] {
  switch (filter) {
    case 'all':
      return entries;
    case 'needs-you':
      return entries.filter((e) => e.ev.type === 'input.requested');
    case 'errors':
      return entries.filter(isError);
  }
}
