import { useEffect, useRef } from 'react';
import { isTypingTarget } from '../actions/shortcuts.js';
import { cls } from './cls.js';

/**
 * The confirm line for an action that asks first outside a menu: `<text>  [Enter] yes  [Esc] no`, above the
 * strip. Opening it moves the focus to its yes button (and closing it gives the focus back when nothing else took
 * it). Esc says no from anywhere; Enter says yes from anywhere but a text field, so an Enter meant for a field
 * never answers it.
 */
export function Confirm({ text, danger, onYes, onNo }: { text: string; danger: boolean; onYes(): void; onNo(): void }) {
  const latest = useRef({ onYes, onNo });
  latest.current = { onYes, onNo };
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    yes.current?.focus();
    return () => {
      const now = document.activeElement;
      const lost = now === null || now === document.body || !now.isConnected;
      if (lost && before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus();
    };
  }, []);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      if (e.key === 'Enter' && isTypingTarget(e.target)) return;
      // Enter on one of the confirm's own buttons is that button's click (so Enter on `[Esc] no` says no).
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement && root.current?.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter') latest.current.onYes();
      else latest.current.onNo();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div ref={root} className="confirm" role="alertdialog" aria-label={text}>
      <span className={cls('confirm__text', danger && 'danger')}>{text}</span>
      {'  '}
      <button ref={yes} type="button" className="link" onClick={onYes}>
        [Enter] yes
      </button>
      {'  '}
      <button type="button" className="link" onClick={onNo}>
        [Esc] no
      </button>
    </div>
  );
}
