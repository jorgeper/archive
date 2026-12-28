import { beforeEach, expect, it, vi } from 'vitest';
import { TauriNative } from '../src/native/tauri-native.js';

type Handler = (event: { payload: unknown }) => void;

const m = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  open: vi.fn<(opts: unknown) => Promise<string | null>>(),
  isPermissionGranted: vi.fn<() => Promise<boolean>>(),
  requestPermission: vi.fn<() => Promise<string>>(),
  sendNotification: vi.fn<(opts: unknown) => void>(),
  isFocused: vi.fn<() => Promise<boolean>>(),
  openPath: vi.fn<(path: string) => Promise<void>>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: m.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: Handler) => {
    const set = m.listeners.get(name) ?? new Set<Handler>();
    m.listeners.set(name, set);
    set.add(handler);
    return () => set.delete(handler);
  },
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ isFocused: m.isFocused }) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: m.open }));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: m.isPermissionGranted,
  requestPermission: m.requestPermission,
  sendNotification: m.sendNotification,
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: m.openPath }));

/** Delivers `payload` to every listener of `name`, as Rust's `app.emit` would. */
function emit(name: string, payload: unknown): void {
  for (const handler of [...(m.listeners.get(name) ?? [])]) handler({ payload });
}
const listenerCount = (name: string): number => m.listeners.get(name)?.size ?? 0;

/** Answers `platform` and the commands in `answers`; anything else resolves undefined. */
function answer(answers: Record<string, (args?: Record<string, unknown>) => unknown> = {}): void {
  m.invoke.mockImplementation(async (cmd, args) => (cmd === 'platform' ? 'macos' : answers[cmd]?.(args)));
}

beforeEach(() => {
  vi.resetAllMocks();
  m.listeners.clear();
  answer();
});

it('startSupervisor passes the home and maps the Rust result to ok/output or error', async () => {
  const native = await TauriNative.create();
  answer({ start_supervisor: () => ({ ok: false, output: '', error: 'zsh: command not found: ando' }) });
  expect(await native.startSupervisor('/Users/me/.ando')).toEqual({ ok: false, error: 'zsh: command not found: ando' });
  expect(m.invoke).toHaveBeenCalledWith('start_supervisor', { home: '/Users/me/.ando' });

  answer({ start_supervisor: () => ({ ok: true, output: 'supervisor started', error: '' }) });
  expect(await native.startSupervisor('/h')).toEqual({ ok: true, output: 'supervisor started' });
});

it('editInEditor delivers only its own watch id, and the stop function unlistens and calls stop_edit', async () => {
  const native = await TauriNative.create();
  answer({ edit_in_editor: () => ({ watch_id: 7, fallback: null }) });
  const onChange = vi.fn();
  const onFallback = vi.fn();
  const stop = await native.editInEditor('writer.yaml', 'name: writer\n', onChange, onFallback);
  expect(onFallback).not.toHaveBeenCalled();
  expect(m.invoke).toHaveBeenCalledWith('edit_in_editor', { name: 'writer.yaml', text: 'name: writer\n' });
  expect(listenerCount('ando://edited')).toBe(1);

  emit('ando://edited', { watch_id: 8, text: 'another copy' });
  emit('ando://edited', { watch_id: 7, text: 'name: writer\nmodel: x\n' });
  expect(onChange.mock.calls).toEqual([['name: writer\nmodel: x\n']]);

  stop();
  expect(m.invoke).toHaveBeenCalledWith('stop_edit', { watchId: 7 });
  expect(listenerCount('ando://edited')).toBe(0);
  stop();
  expect(m.invoke.mock.calls.filter(([cmd]) => cmd === 'stop_edit')).toHaveLength(1);
});

it('editInEditor reports a terminal editor skipped for the default app through onFallback, and still watches', async () => {
  const native = await TauriNative.create();
  answer({ edit_in_editor: () => ({ watch_id: 3, fallback: 'nvim' }) });
  const onChange = vi.fn();
  const onFallback = vi.fn();
  await native.editInEditor('writer.yaml', 'x', onChange, onFallback);
  expect(onFallback.mock.calls).toEqual([['nvim']]);
  emit('ando://edited', { watch_id: 3, text: 'y' });
  expect(onChange.mock.calls).toEqual([['y']]);
  // Without a callback the fallback is just not reported.
  await expect(native.editInEditor('writer.yaml', 'x', () => {})).resolves.toBeTypeOf('function');
});

it('editInEditor rejects with the Rust error and leaves no listener behind', async () => {
  const native = await TauriNative.create();
  m.invoke.mockImplementation(async (cmd) => {
    if (cmd === 'platform') return 'macos';
    throw 'could not open writer.yaml in an editor: no such program';
  });
  await expect(native.editInEditor('writer.yaml', 'x', () => {})).rejects.toThrow('could not open writer.yaml in an editor: no such program');
  expect(listenerCount('ando://edited')).toBe(0);
});

it('setBadge sends the count, 0 included', async () => {
  const native = await TauriNative.create();
  await native.setBadge(0);
  await native.setBadge(2);
  expect(m.invoke).toHaveBeenCalledWith('set_badge', { count: 0 });
  expect(m.invoke).toHaveBeenCalledWith('set_badge', { count: 2 });
});

it('pickFolder and pickFile open the native dialog and answer null on cancel', async () => {
  const native = await TauriNative.create();
  m.open.mockResolvedValueOnce(null);
  expect(await native.pickFolder({ title: 'Ando home', defaultPath: '/Users/me' })).toBeNull();
  expect(m.open).toHaveBeenLastCalledWith({ directory: true, multiple: false, title: 'Ando home', defaultPath: '/Users/me' });

  const filters = [{ name: 'YAML or JSON', extensions: ['yaml', 'yml', 'json'] }];
  m.open.mockResolvedValueOnce('/defs/gh.yaml');
  expect(await native.pickFile({ title: 'MCP definition', filters })).toBe('/defs/gh.yaml');
  expect(m.open).toHaveBeenLastCalledWith({ directory: false, multiple: false, title: 'MCP definition', filters });
});

it('notify asks for permission when it is not granted yet and sends only once granted', async () => {
  const native = await TauriNative.create();
  m.isPermissionGranted.mockResolvedValue(false);
  m.requestPermission.mockResolvedValueOnce('granted');
  await native.notify('librarian needs you', 'permission: Bash');
  expect(m.requestPermission).toHaveBeenCalledTimes(1);
  expect(m.sendNotification).toHaveBeenCalledWith({ title: 'librarian needs you', body: 'permission: Bash' });

  m.requestPermission.mockResolvedValueOnce('denied');
  await native.notify('a', 'b');
  expect(m.sendNotification).toHaveBeenCalledTimes(1);

  m.isPermissionGranted.mockResolvedValue(true);
  await native.notify('c', 'd');
  expect(m.requestPermission).toHaveBeenCalledTimes(2);
  expect(m.sendNotification).toHaveBeenLastCalledWith({ title: 'c', body: 'd' });
});

it('readTextFile reads through Rust and rejects with its error', async () => {
  const native = await TauriNative.create();
  answer({ read_text_file: (args) => `text of ${String(args?.['path'])}` });
  expect(await native.readTextFile('/defs/gh.yaml')).toBe('text of /defs/gh.yaml');

  m.invoke.mockImplementation(async (cmd) => {
    if (cmd === 'platform') return 'macos';
    throw 'file larger than 5 MB';
  });
  await expect(native.readTextFile('/big.yaml')).rejects.toThrow('file larger than 5 MB');
});

it('isFocused asks the window; openPath goes through the opener; platform is the Rust OS', async () => {
  m.invoke.mockImplementation(async (cmd) => (cmd === 'platform' ? 'linux' : undefined));
  const native = await TauriNative.create();
  expect(native.platform()).toBe('linux');
  m.isFocused.mockResolvedValueOnce(false);
  expect(await native.isFocused()).toBe(false);
  await native.openPath('/Users/me/.ando/logs/supervisor.log');
  expect(m.openPath).toHaveBeenCalledWith('/Users/me/.ando/logs/supervisor.log');
});

it('onAppMenu reports the menu items Rust emits and stops on unsubscribe, even before the listener is ready', async () => {
  const native = await TauriNative.create();
  const items: string[] = [];
  const off = native.onAppMenu((item) => items.push(item));
  await vi.waitFor(() => expect(listenerCount('ando://menu')).toBe(1));
  emit('ando://menu', 'preferences');
  emit('ando://menu', 'palette');
  emit('ando://menu', 'something-else');
  expect(items).toEqual(['preferences', 'palette']);
  off();
  expect(listenerCount('ando://menu')).toBe(0);

  const early = native.onAppMenu(() => items.push('late'));
  early();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(listenerCount('ando://menu')).toBe(0);
});
