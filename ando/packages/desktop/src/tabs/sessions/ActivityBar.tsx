import { cls } from '../../components/cls.js';
import { useReducedMotion } from '../../hooks/useReducedMotion.js';

/**
 * The 2px track above the composer; while the agent works an indeterminate running-colour bar slides along it
 * (`.bar.is-live`), or with reduced motion fills it, still (`.bar.is-static`). Otherwise the track is empty.
 */
export function ActivityBar({ live }: { live: boolean }) {
  const reduced = useReducedMotion();
  return <div className="activity-bar" aria-hidden="true">{live && <div className={cls('bar', reduced ? 'is-static' : 'is-live')} />}</div>;
}
