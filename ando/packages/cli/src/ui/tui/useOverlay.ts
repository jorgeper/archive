import { useCallback, useRef, useState } from 'react';
import type { Action, Group, PaletteMode } from './actions/registry.js';
import type { FormSpec, FormValues } from './form/spec.js';

/** Where an action menu is drawn: beside the selected sidebar row, or centred over the detail. */
export type MenuAnchor = 'sidebar' | 'detail';

/**
 * At most one overlay is open (§4.3). `rowId` on a menu or confirm is the row it was opened for: when that row leaves
 * the list (deleted elsewhere) the overlay closes instead of acting on the row that took its place. A confirm opened
 * from a menu keeps the menu's placement in `menu`, so it is drawn in the same popup.
 */
export type Overlay =
  | null
  | { kind: 'menu'; group: Group; anchor: MenuAnchor; rowId: string | null }
  | { kind: 'confirm'; action: Action; rowId: string | null; menu: { group: Group; anchor: MenuAnchor } | null }
  | { kind: 'form'; spec: FormSpec; submit: (v: FormValues) => Promise<void>; error: string | null }
  /** `query` is the palette's initial text; `mode` 'accelerators' is the help. */
  | { kind: 'palette'; query: string; mode: PaletteMode }
  | { kind: 'command' };

/**
 * The shell's overlay, and the highlighted row of an open menu (reset to the top whenever an overlay opens).
 * `formOpen(submit)` reads the overlay as of the last change, not the last render: whether the form opened with
 * `submit` is still the open overlay (a late submit result must not close what replaced it).
 */
export function useOverlay() {
  const [overlay, setOverlayState] = useState<Overlay>(null);
  const current = useRef<Overlay>(null);
  const setOverlay = useCallback((o: Overlay): void => {
    current.current = o;
    setOverlayState(o);
  }, []);
  const [index, setIndex] = useState(0);
  const open = useCallback((o: Exclude<Overlay, null>): void => {
    setOverlay(o);
    setIndex(0);
  }, []);
  const close = useCallback((): void => setOverlay(null), []);
  const setFormError = useCallback((error: string | null): void => {
    const o = current.current;
    if (o?.kind === 'form' && o.error !== error) setOverlay({ ...o, error });
  }, []);
  const formOpen = useCallback((submit: (v: FormValues) => Promise<void>): boolean => {
    const o = current.current;
    return o?.kind === 'form' && o.submit === submit;
  }, []);
  /** Changes the spec of the form opened with `submit` (its title, locked fields), if that form is still open. */
  const updateForm = useCallback((submit: (v: FormValues) => Promise<void>, change: (spec: FormSpec) => FormSpec): void => {
    const o = current.current;
    if (o?.kind === 'form' && o.submit === submit) setOverlay({ ...o, spec: change(o.spec) });
  }, []);
  /** The overlay as of the last change (a mouse event can arrive before the render that shows it). */
  const peek = useCallback((): Overlay => current.current, []);
  return { overlay, open, close, setFormError, formOpen, updateForm, index, setIndex, peek };
}
