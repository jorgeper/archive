import type { Key } from 'ink';
import { describe, expect, it, vi } from 'vitest';
import type { Action } from '../src/ui/tui/actions/registry.js';
import { cycleFocus, focusTargets, handleKey, type KeyDeps, quitAllowed } from '../src/ui/tui/keys.js';
import type { Overlay } from '../src/ui/tui/useOverlay.js';
import { context, SESSION_ID } from './helpers/tui-fixtures.js';

/** A key press: only the named flags set. */
const press = (flags: Partial<Key> = {}): Key => flags as Key;

function setup(overlay: Overlay, focus: KeyDeps['focus'] = 'sidebar') {
  const { ctx } = context('sessions', { state: 'idle' });
  const action: Action = { id: 'test.complete', label: 'Complete task', group: 'session', accelerator: 'c', applies: () => true, run: vi.fn(async () => undefined) };
  const d: KeyDeps = {
    model: ctx.model,
    ctx,
    overlay,
    menu: { actions: [action], index: 0, setIndex: vi.fn() },
    focus,
    setFocus: vi.fn(),
    focusSidebar: vi.fn(),
    paneOwnsKeys: false,
    openMenu: vi.fn(),
    openPalette: vi.fn(),
    closeOverlay: vi.fn(),
    runAction: vi.fn(),
    confirmRun: vi.fn(),
    quit: vi.fn(),
    errors: { any: false, dismiss: vi.fn() },
    drawer: { open: false, close: vi.fn(), page: vi.fn() },
  };
  return { d, action };
}

describe('handleKey', () => {
  const menuFor = (rowId: string | null): Overlay => ({ kind: 'menu', group: 'session', anchor: 'sidebar', rowId });

  it('Enter in a menu runs the highlighted action while its row is still the selection', () => {
    const { d, action } = setup(menuFor(SESSION_ID));
    handleKey('', press({ return: true }), d);
    expect(d.runAction).toHaveBeenCalledWith(action);
    expect(d.closeOverlay).not.toHaveBeenCalled();
  });

  it('Review Focus 2: Enter in a menu whose row is no longer selected closes it without running anything', () => {
    const { d } = setup(menuFor('ses_deleted'));
    handleKey('', press({ return: true }), d);
    expect(d.runAction).not.toHaveBeenCalled();
    expect(d.closeOverlay).toHaveBeenCalledTimes(1);
  });

  it('Review Focus 2: an accelerator in a stale menu closes it without running anything', () => {
    const { d } = setup(menuFor('ses_deleted'));
    handleKey('c', press(), d);
    expect(d.runAction).not.toHaveBeenCalled();
    expect(d.closeOverlay).toHaveBeenCalledTimes(1);
  });

  it('q quits from the sidebar and from the header, not from the detail or with a menu open', () => {
    for (const [focus, overlay, quits] of [
      ['sidebar', null, true],
      ['header', null, true],
      ['detail', null, false],
      ['sidebar', menuFor(SESSION_ID), false],
    ] as const) {
      const { d } = setup(overlay, focus);
      handleKey('q', press(), d);
      expect(d.quit, `${focus} ${overlay?.kind ?? 'no overlay'}`).toHaveBeenCalledTimes(quits ? 1 : 0);
    }
  });
});

describe('tab keys', () => {
  it('← and → switch to the previous and next tab (wrapping) while the header has focus; Enter or ↓ moves to the list', () => {
    const right = setup(null, 'header');
    handleKey('', press({ rightArrow: true }), right.d);
    expect(right.d.model.setTab).toHaveBeenCalledWith('agents');
    const left = setup(null, 'header');
    handleKey('', press({ leftArrow: true }), left.d);
    expect(left.d.model.setTab).toHaveBeenCalledWith('server');
    const enter = setup(null, 'header');
    handleKey('', press({ return: true }), enter.d);
    expect(enter.d.setFocus).toHaveBeenCalledWith('sidebar');
    expect(enter.d.openMenu).not.toHaveBeenCalled();
    const down = setup(null, 'header');
    handleKey('', press({ downArrow: true }), down.d);
    expect(down.d.setFocus).toHaveBeenCalledWith('sidebar');
  });

  it('Tab cycles header → sidebar → detail → header; the Server tab skips the sidebar', () => {
    expect(focusTargets('sessions', true)).toEqual(['header', 'sidebar', 'detail']);
    expect(focusTargets('server', true)).toEqual(['header', 'detail']);
    expect(focusTargets('sessions', false)).toEqual(['header', 'sidebar']);
    expect(cycleFocus('detail', focusTargets('sessions', true), false)).toBe('header');
    expect(cycleFocus('header', focusTargets('sessions', true), true)).toBe('detail');
  });

  it('← and → do not switch tabs from the composer, a form, the detail or the sidebar', () => {
    const composer = setup(null, 'detail');
    composer.d.paneOwnsKeys = true;
    const form = setup({ kind: 'form', spec: { title: 't', submit: 's', fields: [] }, submit: async () => undefined } as unknown as Overlay, 'sidebar');
    for (const [name, { d }] of [['composer', composer], ['form', form], ['detail', setup(null, 'detail')], ['sidebar', setup(null, 'sidebar')]] as const) {
      handleKey('', press({ leftArrow: true }), d);
      handleKey('', press({ rightArrow: true }), d);
      expect(d.model.setTab, name).not.toHaveBeenCalled();
    }
  });
});

describe('palette keys', () => {
  const CTRL_K = press({ ctrl: true });
  it('Ctrl-K opens the palette from anywhere but a form, the : line or the palette itself', () => {
    const menu: Overlay = { kind: 'menu', group: 'session', anchor: 'sidebar', rowId: SESSION_ID };
    for (const focus of ['sidebar', 'detail', 'header'] as const) {
      const { d } = setup(null, focus);
      handleKey('k', CTRL_K, d);
      expect(d.openPalette, focus).toHaveBeenCalledWith();
    }
    // The pane owns its keys (the composer), yet Ctrl-K still reaches the palette.
    const owned = setup(null, 'detail');
    owned.d.paneOwnsKeys = true;
    handleKey('k', CTRL_K, owned.d);
    expect(owned.d.openPalette).toHaveBeenCalledTimes(1);
    const fromMenu = setup(menu);
    handleKey('k', CTRL_K, fromMenu.d);
    expect(fromMenu.d.openPalette).toHaveBeenCalledTimes(1);
    for (const overlay of [{ kind: 'command' }, { kind: 'palette', query: '', mode: 'all' }] as Overlay[]) {
      const { d } = setup(overlay);
      handleKey('k', CTRL_K, d);
      expect(d.openPalette, overlay?.kind).not.toHaveBeenCalled();
    }
  });

  it('/ opens the palette from the sidebar, the bar or a detail without a text input; not from the composer', () => {
    for (const focus of ['sidebar', 'detail', 'header'] as const) {
      const { d } = setup(null, focus);
      handleKey('/', press(), d);
      expect(d.openPalette, focus).toHaveBeenCalledWith();
    }
    const owned = setup(null, 'detail');
    owned.d.paneOwnsKeys = true;
    handleKey('/', press(), owned.d);
    expect(owned.d.openPalette).not.toHaveBeenCalled();
    const menu = setup({ kind: 'menu', group: 'session', anchor: 'sidebar', rowId: SESSION_ID });
    handleKey('/', press(), menu.d);
    expect(menu.d.openPalette).not.toHaveBeenCalled();
  });

  it('? is the help accelerator: it runs ui.help where letters are free', () => {
    const { d } = setup(null, 'sidebar');
    handleKey('?', press(), d);
    expect(d.runAction).toHaveBeenCalledWith(expect.objectContaining({ id: 'ui.help' }));
  });
});

describe('quitAllowed', () => {
  it('is the top level: the sidebar, the header, or the Server tab detail', () => {
    expect(quitAllowed('sidebar', 'sessions', true)).toBe(true);
    expect(quitAllowed('header', 'sessions', true)).toBe(true);
    expect(quitAllowed('header', 'sessions', false)).toBe(true);
    expect(quitAllowed('detail', 'sessions', true)).toBe(false);
    expect(quitAllowed('detail', 'server', true)).toBe(true);
  });
});
