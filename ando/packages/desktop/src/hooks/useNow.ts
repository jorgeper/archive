import { useEffect, useRef, useState } from 'react';
import { stateClass, type DesktopSnapshot } from '../model/snapshot.js';

/**
 * The clock for ages and timers. It ticks every `everyMs` only while `active` (something is running), so a still
 * screen does not re-render; when it becomes active it reads the clock at once.
 */
export function useNow(active: boolean, everyMs = 1000, clock: () => number = Date.now): number {
  const [now, setNow] = useState(clock);
  useEffect(() => {
    if (!active) return;
    setNow(clock());
    const timer = setInterval(() => setNow(clock()), everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs, clock]);
  return now;
}

const SECOND = 1000;
const MINUTE = 60_000;

/**
 * The clock of a tab showing sessions and requests: every second while a session runs (timers) or a pending request
 * is under a minute old (its age counts seconds), else every minute (ages in minutes and up).
 */
export function useSessionsClock(s: Pick<DesktopSnapshot, 'allSessions' | 'inbox'>): number {
  const last = useRef(Date.now());
  const running = s.allSessions.some((x) => stateClass(x) === 'running');
  const fresh = s.inbox.some((r) => last.current - Date.parse(r.created_at) < MINUTE);
  const now = useNow(true, running || fresh ? SECOND : MINUTE);
  last.current = now;
  return now;
}
