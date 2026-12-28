import { cls } from '../../components/cls.js';
import { useReducedMotion } from '../../hooks/useReducedMotion.js';

/**
 * The 2px brand ribbon under the session title: the brand gradient moving (`.is-live`) while a turn runs, else a
 * still `bg2` line. With reduced motion a running turn shows a solid running-colour line (`.is-running`) instead.
 */
export function Ribbon({ live }: { live: boolean }) {
  const reduced = useReducedMotion();
  return <div className={cls('ribbon', live && !reduced && 'is-live', live && reduced && 'is-running')} aria-hidden="true" />;
}
