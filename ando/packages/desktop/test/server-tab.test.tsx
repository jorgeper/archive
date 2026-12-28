// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AndoError, type ConfigShowResult } from '@ando/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopSnapshot } from '../src/model/snapshot.js';
import { loadSettings } from '../src/settings.js';
import { authStatus, configShow, serverLog, serverStatus, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

const REASON = 'E_PROTOCOL_VERSION: the running supervisor is older than this app';

/** The Server tab over a connected snapshot with status, auth, config and log loaded. */
function serverSnap(over: Partial<DesktopSnapshot['server']> = {}, rest: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  return {
    ...snapshot('server'),
    server: { status: serverStatus(), auth: authStatus(), config: configShow(), log: serverLog(), ...over },
    ...rest,
  };
}

const section = (name: string): HTMLElement => screen.getByRole('region', { name });

/** The value beside `label` in a section's `label  value` rows. */
function rowValue(scope: HTMLElement, label: string): string | null {
  const el = within(scope).getByText(label, { selector: '.small-field__label' });
  return el.nextElementSibling?.textContent ?? null;
}

/** Answers the open confirm line with yes. */
async function yes(user: ReturnType<typeof renderApp>['user']): Promise<void> {
  await user.click(screen.getByRole('button', { name: '[Enter] yes' }));
}

describe('Server tab', () => {
  it('shows the status rows including clients and harnesses', () => {
    const { container } = renderApp(serverSnap({ status: serverStatus({ clients: 3, live_sessions: 2 }) }));
    const status = section('Status');
    expect(rowValue(status, 'pid')).toBe('4242');
    expect(rowValue(status, 'version')).toBe('0.1.0');
    expect(rowValue(status, 'protocol')).toBe('1');
    expect(rowValue(status, 'home')).toBe('/Users/me/.ando');
    expect(rowValue(status, 'live sessions')).toBe('2');
    expect(rowValue(status, 'uptime')).toBe('1h 2m');
    expect(rowValue(status, 'clients')).toBe('3');
    expect(rowValue(status, 'harnesses')).toBe('claude-code, fake');
    for (const name of ['Refresh', 'Restart supervisor', 'Stop supervisor']) expect(within(status).getByRole('button', { name })).toBeTruthy();
    expect(within(status).getByRole('button', { name: 'Stop supervisor' }).className).toContain('danger');
    // Full width: no split pane; every section present.
    expect(container.querySelector('.split-pane')).toBeNull();
    for (const name of ['Auth', 'Config', 'Log', 'App']) expect(section(name)).toBeTruthy();
  });

  it('the config form saves through config.update and shows restart to apply with a Restart button', async () => {
    const snap = serverSnap();
    const { model, ui, user, unmount } = renderApp(snap);
    const config = section('Config');
    expect(within(config).queryByText('restart to apply')).toBeNull();
    expect(within(config).getByText('0 disables')).toBeTruthy();

    const harness = within(config).getByLabelText('Default harness') as HTMLSelectElement;
    expect([...harness.options].map((o) => o.value)).toEqual(['claude-code', 'fake']);
    expect(harness.value).toBe('claude-code');
    const max = within(config).getByLabelText('Max concurrent sessions') as HTMLInputElement;
    expect(max.value).toBe('3');
    const idle = within(config).getByLabelText('Worker idle timeout (s)') as HTMLInputElement;
    expect(idle.value).toBe('900');
    const save = within(config).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    // Out of range: the problem shows on the field and Save stays off.
    await user.clear(max);
    await user.type(max, '0');
    expect(within(config).getByText('at least 1')).toBeTruthy();
    expect(save.disabled).toBe(true);

    await user.clear(max);
    await user.type(max, '5');
    await user.selectOptions(harness, 'fake');
    expect(within(config).getByText('unsaved: default harness, max concurrent sessions')).toBeTruthy();
    expect(ui.configFormDirty()).toBe(true);

    // A refusal shows under the buttons, the edits kept.
    model.request.mockRejectedValueOnce(new AndoError('E_VALIDATION', 'max_concurrent_sessions too large'));
    await user.click(save);
    expect(within(config).getByRole('alert').textContent).toBe('E_VALIDATION: max_concurrent_sessions too large');
    expect(max.value).toBe('5');

    // Mod+S (server.saveConfig) saves through the registered slot; the model's reply replaces the config.
    const saved: ConfigShowResult = configShow({
      config: { schema_version: 1, max_concurrent_sessions: 5, worker_idle_timeout_seconds: 900, default_harness: 'fake' },
      restart_required: true,
    });
    model.request.mockImplementationOnce(async () => {
      model.set({ ...model.getSnapshot(), server: { ...model.getSnapshot().server, config: saved } });
      return saved;
    });
    act(() => {
      fireEvent.keyDown(max, { key: 's', metaKey: true });
    });
    await waitFor(() => expect(model.request).toHaveBeenCalledTimes(2));
    expect(model.request).toHaveBeenLastCalledWith('config.update', {
      config: { schema_version: 1, max_concurrent_sessions: 5, worker_idle_timeout_seconds: 900, default_harness: 'fake' },
    });
    const pending = await within(config).findByText('restart to apply');
    expect(pending.className).toContain('state-waiting');
    expect(within(config).queryByRole('alert')).toBeNull();
    expect(within(config).queryByText(/^unsaved:/)).toBeNull();
    expect(ui.configFormDirty()).toBe(false);

    await user.click(within(config).getByRole('button', { name: 'Restart supervisor' }));
    await yes(user);
    expect(model.restartServer).toHaveBeenCalledTimes(1);
    unmount();

    // A config.yaml the running supervisor has not loaded yet (restart_required) shows the line without a save.
    renderApp(serverSnap({ config: configShow({ restart_required: true }) }));
    const later = section('Config');
    expect(within(later).getByText('restart to apply').className).toContain('state-waiting');
    expect(within(later).getByRole('button', { name: 'Restart supervisor' })).toBeTruthy();
  });

  it('config and log sections show the E_PROTOCOL_VERSION reason and offer Restart when unavailable', async () => {
    const snap = serverSnap({ config: null, log: null }, { unavailable: { config: REASON, log: REASON } });
    const { model, user } = renderApp(snap);
    const config = section('Config');
    expect(config.textContent).toContain(REASON);
    expect(within(config).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(within(config).queryByLabelText('Max concurrent sessions')).toBeNull();
    const log = section('Log');
    expect(log.textContent).toContain(REASON);
    expect(within(log).queryByRole('button', { name: 'Open log file' })).toBeNull();

    await user.click(within(config).getByRole('button', { name: 'Restart supervisor' }));
    await yes(user);
    await user.click(within(log).getByRole('button', { name: 'Restart supervisor' }));
    await yes(user);
    expect(model.restartServer).toHaveBeenCalledTimes(2);
  });

  it('Stop supervisor asks first; Restart calls restartServer; Start appears while disconnected', async () => {
    const snap = serverSnap();
    const { model, user } = renderApp(snap);
    const status = section('Status');

    await user.click(within(status).getByRole('button', { name: 'Stop supervisor' }));
    const ask = screen.getByRole('alertdialog');
    expect(ask.textContent).toContain('Stop the supervisor?');
    expect(within(ask).getByText(/Stop the supervisor/).className).toContain('danger');
    expect(model.stopServer).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '[Esc] no' }));
    expect(model.stopServer).not.toHaveBeenCalled();
    await user.click(within(status).getByRole('button', { name: 'Stop supervisor' }));
    await yes(user);
    expect(model.stopServer).toHaveBeenCalledTimes(1);

    await user.click(within(status).getByRole('button', { name: 'Restart supervisor' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('Restart the supervisor?');
    await yes(user);
    expect(model.restartServer).toHaveBeenCalledTimes(1);

    await user.click(within(status).getByRole('button', { name: 'Refresh' }));
    expect(model.loadAuth).toHaveBeenCalledTimes(1);
    expect(model.loadConfig).toHaveBeenCalledTimes(1);
    expect(model.loadLog).toHaveBeenCalledTimes(1);

    // Disconnected: the Status section is the Disconnected view (reason, Start); the App section stays.
    act(() => model.set({ ...model.getSnapshot(), connection: { status: 'disconnected', reason: 'supervisor not running' } }));
    const down = section('Status');
    expect(within(down).getByRole('region', { name: 'Not connected' }).textContent).toContain('supervisor not running');
    expect(within(down).queryByRole('button', { name: 'Stop supervisor' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Config' })).toBeNull();
    expect(section('App')).toBeTruthy();
    await user.click(within(down).getByRole('button', { name: 'Start supervisor' }));
    expect(model.startSupervisor).toHaveBeenCalledTimes(1);

    // Connected again: the tab reloads what it shows.
    act(() => model.set({ ...model.getSnapshot(), connection: { status: 'connected' } }));
    expect(model.loadConfig).toHaveBeenCalledTimes(2);
    expect(model.loadLog).toHaveBeenCalledTimes(2);
    expect(model.loadAuth).toHaveBeenCalledTimes(2);
  });

  it('the auth section shows logged in, source, plan and the instructions', () => {
    const { model } = renderApp(serverSnap());
    const auth = section('Auth');
    expect(auth.textContent).toContain('claude-code');
    const logged = within(auth).getByText('logged in ✓');
    expect(logged.className).toContain('state-running');
    expect(rowValue(auth, 'source')).toBe('keychain');
    expect(rowValue(auth, 'account')).toBe('dev@example.com');
    expect(rowValue(auth, 'plan')).toBe('max');
    expect(rowValue(auth, 'expires')).toBe('2026-12-01T00:00:00.000Z');
    expect(within(auth).getByLabelText('auth setup').textContent).toBe(authStatus().instructions);

    act(() =>
      model.set({ ...model.getSnapshot(), server: { ...model.getSnapshot().server, auth: authStatus({ logged_in: false, account: null, plan: null, expires_at: null }) } }),
    );
    const out = within(section('Auth')).getByText('not logged in ✗');
    expect(out.className).toContain('state-failed');
    expect(rowValue(section('Auth'), 'plan')).toBe('—');
  });

  it('the log tail renders lines and refreshes on the interval while visible', async () => {
    vi.useFakeTimers();
    const lines = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`);
    const { model, native } = renderApp(serverSnap({ log: serverLog(lines) }));
    const log = section('Log');
    const shown = within(log).getAllByText(/^line \d+$/).map((e) => e.textContent);
    expect(shown).toHaveLength(200);
    expect(shown[0]).toBe('line 51');
    expect(shown.at(-1)).toBe('line 250');
    expect(within(log).getByLabelText('Log lines').className).toContain('mono');

    fireEvent.click(within(log).getByRole('button', { name: 'Open log file' }));
    await act(async () => {});
    expect(native.openPath).toHaveBeenCalledWith('/Users/me/.ando/logs/supervisor.log');

    expect(model.loadLog).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(4999));
    expect(model.loadLog).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(model.loadLog).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(5000));
    expect(model.loadLog).toHaveBeenCalledTimes(2);

    // A hidden window skips the refresh.
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => vi.advanceTimersByTime(5000));
    expect(model.loadLog).toHaveBeenCalledTimes(2);
    visibility.mockRestore();

    // Another tab: the interval is gone.
    act(() => model.setTab('overview'));
    act(() => vi.advanceTimersByTime(20_000));
    expect(model.loadLog).toHaveBeenCalledTimes(2);
  });

  it('the log tail follows a refresh only while scrolled to the bottom', () => {
    const base = serverSnap({ log: serverLog(['line 1', 'line 2']) });
    const { model } = renderApp(base);
    const box = within(section('Log')).getByLabelText('Log lines');
    let top = 0;
    let height = 1000;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(box, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    const refresh = (lines: string[]): void => act(() => model.set({ ...base, server: { ...base.server, log: serverLog(lines) } }));

    // At the bottom (within a few px): a refresh keeps it there.
    top = 798;
    fireEvent.scroll(box);
    height = 1100;
    refresh(['line 1', 'line 2', 'line 3']);
    expect(top).toBe(1100);

    // Scrolled up to read: a refresh leaves it where it is.
    top = 300;
    fireEvent.scroll(box);
    height = 1200;
    refresh(['line 1', 'line 2', 'line 3', 'line 4']);
    expect(top).toBe(300);

    // Back at the bottom: it follows again.
    top = 1000;
    fireEvent.scroll(box);
    height = 1300;
    refresh(['line 1', 'line 2', 'line 3', 'line 4', 'line 5']);
    expect(top).toBe(1300);
  });

  it('App settings: toggling notifications persists; Use this home calls model.setHome with the picked folder', async () => {
    const { model, native, user } = renderApp(serverSnap());
    const app = section('App');
    expect(app.textContent).toContain('Prerequisite: the ando CLI on your login shell\'s PATH; the app runs "ando server start" there.');

    const toggle = within(app).getByLabelText('Notifications when something needs you') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await user.click(toggle);
    expect(toggle.checked).toBe(false);
    expect(JSON.parse(window.localStorage.getItem('ando.settings')!)).toEqual({ notifications: false, home: null, markdown: 'terminal' });

    const style = within(app).getByLabelText('Markdown style') as HTMLSelectElement;
    expect(style.value).toBe('terminal');
    await user.selectOptions(style, 'document');
    expect(loadSettings().markdown).toBe('document');
    await user.selectOptions(style, 'terminal');
    expect(loadSettings().notifications).toBe(false);

    const home = within(app).getByLabelText('Ando home') as HTMLInputElement;
    expect(home.value).toBe('/Users/me/.ando');
    const use = within(app).getByRole('button', { name: 'Use this home' }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    native.pickFolder.mockResolvedValueOnce('/Users/me/work-home' as never);
    await user.click(within(app).getByRole('button', { name: 'Choose folder…' }));
    expect(native.pickFolder).toHaveBeenCalledWith({ title: 'Ando home', defaultPath: '/Users/me/.ando' });
    expect(home.value).toBe('/Users/me/work-home');
    expect(use.disabled).toBe(false);

    await user.click(use);
    expect(screen.getByRole('alertdialog').textContent).toContain('/Users/me/work-home');
    expect(model.setHome).not.toHaveBeenCalled();
    await yes(user);
    await waitFor(() => expect(model.setHome).toHaveBeenCalledWith('/Users/me/work-home'));
    expect(loadSettings()).toEqual({ notifications: false, home: '/Users/me/work-home', markdown: 'terminal' });
  });
});
