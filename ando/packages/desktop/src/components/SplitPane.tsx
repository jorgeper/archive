import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useLocalStorage } from '../hooks/useLocalStorage.js';

const isRatio = (v: unknown): v is number => typeof v === 'number' && v > 0 && v < 1;
const round4 = (r: number): number => Math.round(r * 10_000) / 10_000;
const STEP = 0.02;

export type SplitPaneProps = {
  /** Persists the ratio as `ando.split.<id>`. */
  id: string;
  /** Minimum widths of the left and right panes, px. */
  min?: [number, number];
  /** The left pane's share before anything is stored (a double-click on the divider returns to it). */
  initial?: number;
  children: [ReactNode, ReactNode];
};

/**
 * A list on the left and the detail on the right, split by a draggable 1px divider (6px hit area). The ratio is
 * remembered per `id`; a new `id` (another tab in the same place) reads its own. The divider is not a Tab stop
 * (Tab moves between the panes); once clicked, ←/→ move it 2%, and a double-click resets it. The right pane hosts
 * sheets (`data-sheet-host`) and is where `goTo` puts the keyboard (`data-focus="detail"`).
 */
export function SplitPane(props: SplitPaneProps) {
  // Keyed by id: a different id is a different pane, with its own stored ratio and no drag carried over.
  return <Split key={props.id} {...props} />;
}

function Split({ id, min = [320, 360], initial = 0.45, children }: SplitPaneProps) {
  const [stored, store] = useLocalStorage<number>(`ando.split.${id}`, initial, isRatio);
  const [ratio, setRatio] = useState(stored);
  const root = useRef<HTMLDivElement>(null);
  /** Ends the drag under way without committing it (unmount, cancel). */
  const abort = useRef<(() => void) | null>(null);
  const [left, right] = children;

  useEffect(() => () => abort.current?.(), []);

  const width = (): number => root.current?.getBoundingClientRect().width ?? 0;
  const clamp = (r: number, w = width()): number => {
    if (w <= 0) return round4(Math.min(0.95, Math.max(0.05, r)));
    const lo = min[0] / w;
    const hi = (w - min[1]) / w;
    return round4(hi < lo ? lo : Math.min(hi, Math.max(lo, r)));
  };
  const commit = (r: number): void => {
    setRatio(r);
    store(r);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const w = width();
    if (w <= 0) return;
    e.preventDefault();
    e.currentTarget.focus();
    const divider = e.currentTarget;
    const pointer = e.pointerId;
    divider.setPointerCapture?.(pointer);
    const startX = e.clientX;
    const startPx = ratio * w;
    const at = (x: number): number => clamp((startPx + x - startX) / w, w);
    const end = (): void => {
      divider.removeEventListener('pointermove', move);
      divider.removeEventListener('pointerup', up);
      divider.removeEventListener('pointercancel', cancel);
      if (divider.hasPointerCapture?.(pointer)) divider.releasePointerCapture(pointer);
      document.body.classList.remove('is-resizing');
      abort.current = null;
    };
    const move = (ev: globalThis.PointerEvent): void => setRatio(at(ev.clientX));
    const up = (ev: globalThis.PointerEvent): void => {
      end();
      commit(at(ev.clientX));
    };
    const cancel = (): void => {
      end();
      setRatio(stored);
    };
    abort.current = end;
    document.body.classList.add('is-resizing');
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up);
    divider.addEventListener('pointercancel', cancel);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    const delta = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
    if (delta === 0) return;
    e.preventDefault();
    commit(clamp(ratio + delta));
  };

  const pct = Math.round(ratio * 10_000) / 100;
  return (
    <div className="split-pane" ref={root}>
      <div className="split-pane__left" style={{ flexBasis: `${pct}%`, minWidth: min[0] }}>
        {left}
      </div>
      <div
        className="split-pane__divider"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panes"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={-1}
        onPointerDown={onPointerDown}
        onDoubleClick={() => commit(clamp(initial))}
        onKeyDown={onKeyDown}
      />
      <div className="split-pane__right" style={{ minWidth: min[1] }} data-sheet-host="" data-focus="detail" tabIndex={-1}>
        {right}
      </div>
    </div>
  );
}
