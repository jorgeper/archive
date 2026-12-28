// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ServerStatus } from '@ando/protocol';
import type { DesktopSnapshot } from '../src/model/snapshot.js';
import { THEMES } from '../src/theme/index.js';
import { SESSION_ID, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  document.documentElement.removeAttribute('style');
});

const status = (over: Partial<ServerStatus> = {}): ServerStatus => ({
  pid: 42,
  version: '0.1.0',
  protocol: 1,
  home: '/Users/me/.ando',
  live_sessions: 1,
  uptime_s: 60,
  config: { max_concurrent_sessions: 4, default_harness: 'fake' },
  harnesses: ['fake'],
  clients: 2,
  ...over,
});

const key = (k: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key: k, metaKey: mods.meta === true, ctrlKey: mods.ctrl === true, shiftKey: mods.shift === true });

it('renders the wordmark, the eight tabs in order and the Inbox count only when non-zero', () => {
  const { unmount } = renderApp(snapshot('overview'));
  expect(screen.getByText('ando').className).toContain('wordmark');
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Overview', 'Sessions', 'Agents', 'Inbox', 'Skills', 'MCP', 'Memory', 'Server']);
  expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  unmount();

  renderApp(snapshot('overview', { state: 'waiting_for_input', pending: 1 }));
  const inbox = screen.getByRole('tab', { name: /Inbox/ });
  expect(inbox.textContent).toBe('Inbox1');
  expect(within(inbox).getByText('1').className).toContain('state-waiting');
});

it('stats colour the running and need-you counts by state class and dim a null cost', () => {
  const base = snapshot('overview', { state: 'waiting_for_input', pending: 1 });
  const { container, model } = renderApp({ ...base, totals: { running: 3, needsYou: 1, agents: 2, todayUsd: null } });
  const stats = container.querySelector('.stats')!;
  expect(stats.textContent).toBe('3 running · 1 need you · 2 agents · $— today');
  expect(within(stats as HTMLElement).getByText('3').className).toContain('state-running');
  expect(within(stats as HTMLElement).getByText('1').className).toContain('state-waiting');
  expect(within(stats as HTMLElement).getByText('$—').className).toContain('dim');

  act(() => model.set({ ...base, totals: { running: 0, needsYou: 0, agents: 2, todayUsd: 12.4 } }));
  expect(stats.textContent).toBe('0 running · 0 need you · 2 agents · $12.40 today');
  expect(within(stats as HTMLElement).getByText('0', { selector: '.stat-need' }).className).not.toContain('state-waiting');
  expect(within(stats as HTMLElement).getByText('$12.40').className).not.toContain('dim');
  act(() => model.set({ ...base, totals: { running: 0, needsYou: 0, agents: 1, todayUsd: 0 } }));
  expect(stats.textContent).toBe('0 running · 0 need you · 1 agent · $0.00 today');
});

it('switching tabs by click and by Mod+1…Mod+8 calls model.setTab', async () => {
  const { model, user } = renderApp(snapshot('overview'));
  await user.click(screen.getByRole('tab', { name: 'Agents' }));
  expect(model.setTab).toHaveBeenLastCalledWith('agents');
  expect(screen.getByRole('tab', { name: 'Agents' }).getAttribute('aria-selected')).toBe('true');

  const order = ['overview', 'sessions', 'agents', 'inbox', 'skills', 'mcp', 'memory', 'server'];
  order.forEach((tab, i) => {
    act(() => {
      key(String(i + 1), { meta: true });
    });
    expect(model.setTab).toHaveBeenLastCalledWith(tab);
  });
});

it('Mod+digit uses Ctrl on Windows, and ←/→ on the focused tab strip move between tabs', () => {
  const { model } = renderApp(snapshot('overview'), { platform: 'windows' });
  act(() => {
    key('2', { ctrl: true });
  });
  expect(model.setTab).toHaveBeenLastCalledWith('sessions');
  const current = screen.getByRole('tab', { name: 'Sessions' });
  expect(current.tabIndex).toBe(0);
  expect(screen.getByRole('tab', { name: 'Agents' }).tabIndex).toBe(-1);
  act(() => {
    fireEvent.keyDown(current, { key: 'ArrowRight' });
  });
  expect(model.setTab).toHaveBeenLastCalledWith('agents');
});

it('the connection badge reads connected / reconnecting… 2 / supervisor not running', () => {
  const base = snapshot('overview');
  const { container, model } = renderApp(base);
  const badge = () => container.querySelector('.connection')!;
  expect(badge().textContent).toBe('● connected');
  expect(badge().className).toContain('state-running');
  act(() => model.set({ ...base, connection: { status: 'reconnecting', attempt: 2 } }));
  expect(badge().textContent).toBe('○ reconnecting… 2');
  act(() => model.set({ ...base, connection: { status: 'disconnected', reason: 'supervisor not running' } }));
  expect(badge().textContent).toBe('○ supervisor not running');
  for (const reason of ['bash: ando: command not found', 'sh: 1: ando: not found', "fish: Unknown command: ando"]) {
    act(() => model.set({ ...base, connection: { status: 'disconnected', reason } }));
    expect(screen.getByRole('region', { name: 'Not connected' }).textContent).toContain('Prerequisite');
  }
  // Only the shell missing `ando` itself: another "command not found" is not the prerequisite.
  act(() => model.set({ ...base, connection: { status: 'disconnected', reason: 'zsh:1: command not found: node' } }));
  expect(screen.getByRole('region', { name: 'Not connected' }).textContent).not.toContain('Prerequisite');
  act(() => model.set({ ...base, connection: { status: 'starting' } }));
  expect(badge().textContent).toBe('○ starting supervisor…');
});

it('the bottom strip lists stripFor actions with platform glyphs and the version, home and client count on the right', () => {
  const snap: DesktopSnapshot = { ...snapshot('sessions'), server: { status: status(), auth: null, config: null, log: null } };
  const { container, unmount } = renderApp(snap);
  const items = () => [...container.querySelectorAll('.strip__left .strip-item')].map((e) => e.textContent);
  expect(items()).toEqual(['⏎ open', 's send a message', 'i interrupt turn', 'x stop session', 'right-click menu', '⌘K everything']);
  expect(container.querySelector('.strip__right')!.textContent).toBe('supervisor v0.1.0 · ~/.ando · 2 clients');
  unmount();

  const win = renderApp(snap, { platform: 'windows' });
  expect([...win.container.querySelectorAll('.strip__left .strip-item')].map((e) => e.textContent).at(-1)).toBe('Ctrl+K everything');
});

it('the theme switcher lists ten themes; hovering previews (root CSS var changes) and clicking persists ando.theme', async () => {
  const { user } = renderApp(snapshot('overview'));
  const root = document.documentElement;
  const gruvbox = THEMES.find((t) => t.id === 'gruvbox')!;
  const nord = THEMES.find((t) => t.id === 'nord')!;
  expect(root.style.getPropertyValue('--bg0')).toBe(gruvbox.dark.bg0);

  await user.click(screen.getByRole('button', { name: 'Theme' }));
  const popover = screen.getByRole('dialog', { name: 'Theme' });
  expect(within(popover).getAllByRole('row').map((r) => r.firstChild?.textContent)).toEqual(THEMES.map((t) => t.name));
  expect(within(popover).getAllByRole('button')).toHaveLength(30);

  await user.hover(within(popover).getByRole('button', { name: 'Nord Light' }));
  expect(root.style.getPropertyValue('--bg0')).toBe(nord.light.bg0);
  await user.unhover(popover);
  expect(root.style.getPropertyValue('--bg0')).toBe(gruvbox.dark.bg0);

  await user.click(within(popover).getByRole('button', { name: 'Nord Dark' }));
  expect(JSON.parse(window.localStorage.getItem('ando.theme')!)).toEqual({ theme: 'nord', variant: 'dark' });
  expect(root.style.getPropertyValue('--bg0')).toBe(nord.dark.bg0);
  expect(screen.queryByRole('dialog', { name: 'Theme' })).toBeNull();

  act(() => {
    key('T', { meta: true });
  });
  expect(screen.getByRole('dialog', { name: 'Theme' })).toBeTruthy();
  act(() => {
    key('Escape');
  });
  expect(screen.queryByRole('dialog', { name: 'Theme' })).toBeNull();
});

it('while disconnected the body is the Disconnected view and Start calls model.startSupervisor', async () => {
  const base = snapshot('sessions', { disconnected: true });
  const { container, model, user } = renderApp(base);
  const view = screen.getByRole('region', { name: 'Not connected' });
  expect(view.textContent).toContain('supervisor not running');
  expect(container.querySelector('.split-pane')).toBeNull();
  expect(view.textContent).not.toContain('Prerequisite');
  await user.click(within(view).getByRole('button', { name: 'Start supervisor' }));
  expect(model.startSupervisor).toHaveBeenCalledTimes(1);
  await user.click(within(view).getByRole('button', { name: 'Reconnect' }));
  expect(model.reconnect).toHaveBeenCalledTimes(1);
  // The strip shows the Disconnected view's keys.
  expect([...container.querySelectorAll('.strip__left .strip-item')].map((e) => e.textContent).slice(0, 2)).toEqual(['s start supervisor', 'r reconnect']);

  act(() => model.set({ ...base, connection: { status: 'disconnected', reason: 'zsh:1: command not found: ando' } }));
  expect(screen.getByRole('region', { name: 'Not connected' }).textContent).toContain(
    'Prerequisite: the ando CLI on your login shell\'s PATH; the app runs "ando server start" there.',
  );
  for (const reason of ['bash: ando: command not found', 'sh: 1: ando: not found', "fish: Unknown command: ando"]) {
    act(() => model.set({ ...base, connection: { status: 'disconnected', reason } }));
    expect(screen.getByRole('region', { name: 'Not connected' }).textContent).toContain('Prerequisite');
  }
  // Only the shell missing `ando` itself: another "command not found" is not the prerequisite.
  act(() => model.set({ ...base, connection: { status: 'disconnected', reason: 'zsh:1: command not found: node' } }));
  expect(screen.getByRole('region', { name: 'Not connected' }).textContent).not.toContain('Prerequisite');
  act(() => model.set({ ...base, connection: { status: 'starting' } }));
  expect((screen.getByRole('button', { name: 'Start supervisor' }) as HTMLButtonElement).disabled).toBe(true);
});

it('an ok toast is removed after 4 s; an err toast stays until Esc', () => {
  vi.useFakeTimers();
  const base = snapshot('overview');
  const { model } = renderApp({
    ...base,
    toasts: [
      { id: 1, kind: 'ok', text: 'copied ses_1' },
      { id: 2, kind: 'err', text: 'E_BOOM: it broke' },
    ],
  });
  const region = screen.getByRole('region', { name: 'Notifications' });
  expect(within(region).getByText('copied ses_1')).toBeTruthy();
  act(() => vi.advanceTimersByTime(3999));
  expect(within(region).queryByText('copied ses_1')).not.toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(within(region).queryByText('copied ses_1')).toBeNull();
  act(() => vi.advanceTimersByTime(60_000));
  expect(within(region).getByText('E_BOOM: it broke')).toBeTruthy();
  act(() => {
    key('Escape');
  });
  expect(model.dismissToast).toHaveBeenCalledWith(2);
  expect(within(region).queryByText('E_BOOM: it broke')).toBeNull();

  act(() => {
    model.toast('err', 'E_AGAIN: second');
  });
  fireEvent.click(within(region).getByRole('button', { name: 'Dismiss' }));
  expect(within(region).queryByText('E_AGAIN: second')).toBeNull();
});

it('single-letter shortcuts do not fire while a textarea has focus; Mod+K does', () => {
  const { ui } = renderApp(snapshot('sessions'));
  const ta = document.createElement('textarea');
  document.body.append(ta);
  ta.focus();
  act(() => {
    key('s', {}, ta);
  });
  expect(ui.focusComposer).not.toHaveBeenCalled();
  act(() => {
    key('K', { meta: true }, ta);
  });
  expect(ui.openPalette).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog', { name: 'Everything' })).toBeTruthy();
  ta.remove();

  act(() => {
    key('Escape');
  });
  act(() => {
    key('s');
  });
  expect(ui.goTo).toHaveBeenCalledWith('sessions', SESSION_ID);
  expect(ui.focusComposer).toHaveBeenCalledTimes(1);
});

it('Mod+N opens the New session sheet over the detail pane; Cancel closes it', async () => {
  const { container, ui, user } = renderApp(snapshot('sessions'));
  act(() => {
    key('N', { meta: true });
  });
  expect(ui.openForm).toHaveBeenCalledTimes(1);
  const sheet = screen.getByRole('dialog', { name: 'New session' });
  expect(sheet.closest('[data-sheet-host]')).toBe(container.querySelector('.split-pane__right'));
  await user.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
});

it('the app menu: Preferences… opens the Server tab and scrolls its App section into view; Command palette opens the palette', async () => {
  const scrolled: Element[] = [];
  const scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this);
  });
  Element.prototype.scrollIntoView = scrollIntoView;
  const { model, native, ui, unmount } = renderApp(snapshot('sessions'));
  expect(native.onAppMenu).toHaveBeenCalledTimes(1);
  const onItem = native.onAppMenu.mock.calls[0]![0];

  scrolled.length = 0; // the Sessions table scrolls its selected row on mount
  act(() => onItem('preferences'));
  expect(model.setTab).toHaveBeenCalledWith('server');
  await vi.waitFor(() => expect(scrolled).toEqual([screen.getByRole('region', { name: 'App' })]));

  act(() => onItem('palette'));
  expect(ui.openPalette).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog', { name: 'Everything' })).toBeTruthy();

  unmount();
  expect(native.offAppMenu).toHaveBeenCalledTimes(1);
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

it('⌘⌫ in the composer does not open Delete session (nor in the agent form a Delete agent); away from a field it asks', async () => {
  const { model, user, unmount } = renderApp(snapshot('sessions', { state: 'idle' }));
  const box = screen.getByRole('textbox', { name: 'Message' });
  await user.click(box);
  await user.type(box, 'drop the last word');
  await user.keyboard('{Meta>}{Backspace}{/Meta}');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(model.deleteSession).not.toHaveBeenCalled();
  expect(model.request).not.toHaveBeenCalled();
  // Not a field: the key is the action's (it asks first).
  box.blur();
  act(() => {
    key('Backspace', { meta: true });
  });
  expect(screen.getByRole('alertdialog').textContent).toContain('Delete');
  expect(model.deleteSession).not.toHaveBeenCalled();
  unmount();

  const agents = renderApp(snapshot('agents'));
  const field = within(screen.getByRole('form')).getAllByRole('textbox')[0]!;
  await agents.user.click(field);
  await agents.user.keyboard('{Meta>}{Backspace}{/Meta}');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(agents.model.deleteAgent).not.toHaveBeenCalled();
});

it('Enter typed in a field does not answer an open confirm; the confirm takes the focus on its Yes button', async () => {
  const { model, user } = renderApp(snapshot('sessions', { state: 'idle' }));
  act(() => {
    key('Backspace', { meta: true });
  });
  const ask = screen.getByRole('alertdialog');
  expect(document.activeElement).toBe(within(ask).getByRole('button', { name: '[Enter] yes' }));

  // The user clicks back into the composer and presses Enter: the confirm stays open, nothing is deleted.
  const box = screen.getByRole('textbox', { name: 'Message' });
  await user.click(box);
  await user.keyboard('{Enter}');
  expect(screen.getByRole('alertdialog')).toBe(ask);
  expect(model.deleteSession).not.toHaveBeenCalled();
  // Escape still closes it from the field.
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('alertdialog')).toBeNull();

  // Asked again, Enter on the focused Yes answers it once.
  box.blur();
  act(() => {
    key('Backspace', { meta: true });
  });
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(model.deleteSession).toHaveBeenCalledTimes(1);
});

it('Enter on the focused [Esc] no button says no, not yes', async () => {
  const { model, user } = renderApp(snapshot('sessions', { state: 'idle' }));
  act(() => {
    key('Backspace', { meta: true });
  });
  const ask = screen.getByRole('alertdialog');
  within(ask).getByRole('button', { name: '[Esc] no' }).focus();
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(model.deleteSession).not.toHaveBeenCalled();
});
