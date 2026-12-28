import { useEffect, useRef } from 'react';
import type { Toast } from '../model/snapshot.js';

/** How long an ok or info toast stays (it fades over the last part). */
export const TOAST_MS = 4000;

/**
 * Top-right, oldest first. Ok and info toasts go after 4 s; an err toast stays until its × or Esc (the newest err
 * first). `keyboard` is off while an overlay owns Esc.
 */
export function Toasts({ toasts, onDismiss, keyboard = true }: { toasts: Toast[]; onDismiss(id: number): void; keyboard?: boolean }) {
  const latest = useRef({ toasts, onDismiss });
  latest.current = { toasts, onDismiss };

  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      const err = [...latest.current.toasts].reverse().find((t) => t.kind === 'err');
      if (err !== undefined) latest.current.onDismiss(err.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keyboard]);

  return (
    <div className="toasts" role="region" aria-label="Notifications">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss(id: number): void }) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (toast.kind === 'err') return;
    const timer = setTimeout(() => dismiss.current(toast.id), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast.id, toast.kind]);
  return (
    <div className={`toast toast--${toast.kind}`} role={toast.kind === 'err' ? 'alert' : 'status'}>
      <span className="toast__text">{toast.text}</span>
      {toast.kind === 'err' && (
        <button type="button" className="toast__close" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
          ×
        </button>
      )}
    </div>
  );
}
