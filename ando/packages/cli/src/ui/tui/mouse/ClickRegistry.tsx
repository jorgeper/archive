import { Box, type BoxProps, type DOMElement, measureElement } from 'ink';
import { createContext, type MutableRefObject, type ReactNode, use, useLayoutEffect, useMemo, useRef } from 'react';
import { type HitBox, hitTest } from './hit.js';
import type { MouseEvent } from './parse.js';

export type ClickHandlers = { onClick?: () => void; onDoubleClick?: () => void; onRightClick?: () => void; onWheel?: (dy: number) => void };

/**
 * Which surfaces can take a click: the screen (`base`), an open popup (menu, confirm, palette) or an open form. The
 * shell hit-tests only the layer that owns the keyboard, so a click never reaches what a popup or a form covers.
 * `top` (the toasts) is drawn over all of them and is hit first, whichever layer has the keyboard.
 */
export type ClickLayer = 'base' | 'popup' | 'form' | 'top';

export type ClickBox = HitBox & { handlers: ClickHandlers; layer: ClickLayer };

/** The registered regions, measured on demand (after render: `measureElement` reads the last layout). */
export type ClickRegistry = { boxes(): ClickBox[] };

type Entry = { id: string; ref: { current: DOMElement | null }; handlers: { current: ClickHandlers }; layer: ClickLayer };

/** A registry the provider fills; `register` returns the unregister. */
export type MutableClickRegistry = ClickRegistry & { register(entry: Entry): () => void };

/** Whether a node clips its children (Ink's `overflow` / `overflowX` / `overflowY`). */
function clips(node: DOMElement): { x: boolean; y: boolean } {
  const s = node.style;
  return { x: s.overflow === 'hidden' || s.overflowX === 'hidden', y: s.overflow === 'hidden' || s.overflowY === 'hidden' };
}

/** `node`'s measured box cut to every clipping ancestor (rows windowed out of a pane are not hit). */
function visibleBox(node: DOMElement): { x: number; y: number; width: number; height: number } {
  const m = measureElement(node);
  let x0 = m.x;
  let y0 = m.y;
  let x1 = m.x + m.width;
  let y1 = m.y + m.height;
  for (let p = node.parentNode; p !== undefined && p !== null; p = p.parentNode) {
    if (p.yogaNode === undefined) continue;
    const c = clips(p);
    if (!c.x && !c.y) continue;
    const pm = measureElement(p);
    if (c.x) {
      x0 = Math.max(x0, pm.x);
      x1 = Math.min(x1, pm.x + pm.width);
    }
    if (c.y) {
      y0 = Math.max(y0, pm.y);
      y1 = Math.min(y1, pm.y + pm.height);
    }
  }
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

export function createClickRegistry(): MutableClickRegistry {
  const entries = new Set<Entry>();
  return {
    register(entry) {
      entries.add(entry);
      return () => entries.delete(entry);
    },
    boxes() {
      const out: ClickBox[] = [];
      for (const e of entries) {
        const node = e.ref.current;
        if (node === null) continue;
        const b = visibleBox(node);
        // Not laid out yet (or clipped away): nothing to hit.
        if (b.width <= 0 || b.height <= 0) continue;
        out.push({ id: e.id, ...b, handlers: e.handlers.current, layer: e.layer });
      }
      return out;
    },
  };
}

const RegistryContext = createContext<MutableClickRegistry | null>(null);
const LayerContext = createContext<ClickLayer>('base');

/** Gives the subtree's `Clickable`s a registry; `registryRef` lets the shell read it from its mouse handler. */
export function ClickRegistryProvider({ children, registryRef }: { children: ReactNode; registryRef: MutableRefObject<ClickRegistry> }) {
  const registry = useMemo(createClickRegistry, []);
  registryRef.current = registry;
  return <RegistryContext value={registry}>{children}</RegistryContext>;
}

/** The `Clickable`s inside belong to `layer`. */
export function ClickLayerScope({ layer, children }: { layer: ClickLayer; children: ReactNode }) {
  return <LayerContext value={layer}>{children}</LayerContext>;
}

/**
 * A `Box` whose region takes clicks, double-clicks, right-clicks or the wheel. Outside a `ClickRegistryProvider` (the
 * attach app) it is a plain `Box`. The handlers are read when the event arrives, so they may change every render.
 */
export function Clickable({ id, children, onClick, onDoubleClick, onRightClick, onWheel, ...box }: ClickHandlers & { id: string; children?: ReactNode } & BoxProps) {
  const registry = use(RegistryContext);
  const layer = use(LayerContext);
  const ref = useRef<DOMElement | null>(null);
  const handlers = useRef<ClickHandlers>({});
  handlers.current = {
    ...(onClick === undefined ? {} : { onClick }),
    ...(onDoubleClick === undefined ? {} : { onDoubleClick }),
    ...(onRightClick === undefined ? {} : { onRightClick }),
    ...(onWheel === undefined ? {} : { onWheel }),
  };
  useLayoutEffect(() => registry?.register({ id, ref, handlers, layer }), [registry, id, layer]);
  return (
    <Box ref={ref} {...box}>
      {children}
    </Box>
  );
}

/** Press and release on one cell within this long is a click; two clicks on one cell within it, a double-click. */
export const CLICK_MS = 400;

export type ClickState = {
  /** The last left press not yet released. */
  down: { x: number; y: number; at: number } | null;
  /** The last single click, and the box it hit, while a second one could still make it a double. */
  last: { x: number; y: number; at: number; id: string | null } | null;
};
export const INITIAL_CLICK_STATE: ClickState = { down: null, last: null };

export type Fired = 'click' | 'double' | 'right' | 'wheel' | null;

/**
 * One mouse event against the measured boxes (pure given `now`): which gesture it completes and the innermost box
 * with a handler for it. A double-click's second click must land on the box the first one hit (else `hit` is null:
 * the first click changed the screen under the pointer, and the second must not act on what took its place); only
 * a box's `onDoubleClick` answers it (the caller never runs `onClick` a second time). The right button fires on
 * press; a drag never clicks.
 */
export function dispatchMouse(
  e: MouseEvent,
  registry: ClickRegistry,
  state: ClickState,
  now: number = Date.now(),
): { state: ClickState; fired: Fired; hit: ClickBox | null } {
  const pick = (has: (h: ClickHandlers) => boolean): ClickBox | null => {
    const boxes = registry.boxes().filter((b) => has(b.handlers));
    return (hitTest(boxes, e.x, e.y) as ClickBox | null) ?? null;
  };
  const none = { state, fired: null, hit: null } as const;
  if (e.kind === 'wheel') return { state, fired: 'wheel', hit: pick((h) => h.onWheel !== undefined) };
  if (e.button === 'right') return e.kind === 'down' ? { state: INITIAL_CLICK_STATE, fired: 'right', hit: pick((h) => h.onRightClick !== undefined) } : none;
  if (e.kind === 'drag') return none;
  // Some terminals report a release without its button.
  if (e.button !== 'left' && !(e.kind === 'up' && e.button === 'none')) return none;
  if (e.kind === 'down') return { state: { ...state, down: { x: e.x, y: e.y, at: now } }, fired: null, hit: null };
  const d = state.down;
  if (d === null || d.x !== e.x || d.y !== e.y || now - d.at > CLICK_MS) return { state: { ...state, down: null }, fired: null, hit: null };
  const hit = pick((h) => h.onClick !== undefined || h.onDoubleClick !== undefined);
  const l = state.last;
  if (l !== null && l.x === e.x && l.y === e.y && now - l.at <= CLICK_MS) {
    return { state: INITIAL_CLICK_STATE, fired: 'double', hit: hit !== null && hit.id === l.id ? hit : null };
  }
  return { state: { down: null, last: { x: e.x, y: e.y, at: now, id: hit?.id ?? null } }, fired: 'click', hit };
}
