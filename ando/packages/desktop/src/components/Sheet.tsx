import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** The current tab's detail pane (a `SplitPane`'s right side), else the body (a tab without a split). */
function findHost(): { el: Element; fallback: boolean } | null {
  const pane = document.querySelector('[data-sheet-host]');
  if (pane !== null) return { el: pane, fallback: false };
  const body = document.querySelector('[data-sheet-fallback]');
  return body === null ? null : { el: body, fallback: true };
}

/**
 * A panel that slides over the detail pane from the right, as wide as that pane, never over the list: forms open
 * here so the live state stays in view. Without a split it takes the right part of the body.
 */
export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children?: ReactNode }) {
  const [host, setHost] = useState<{ el: Element; fallback: boolean } | null>(null);
  // Every render: a tab switch replaces the pane.
  useLayoutEffect(() => {
    const next = findHost();
    if (next?.el !== host?.el) setHost(next);
  });
  if (host === null) return null;
  return createPortal(
    <section className={host.fallback ? 'sheet sheet--fallback' : 'sheet'} role="dialog" aria-modal="false" aria-label={title}>
      <header className="sheet__title">
        <span>{title}</span>
        <button type="button" className="sheet__close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="sheet__body">{children}</div>
    </section>,
    host.el,
  );
}
