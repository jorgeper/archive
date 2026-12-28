import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AndoHome, ConfigSchema, removeTree, writeYamlAtomic } from '@ando/core';
import { FakeRuntime } from '@ando/runtime-fake';
import { readPid, runSupervisor } from '@ando/supervisor';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { runCli } from './helpers/cli-harness.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { detailFocused, detailTitle } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [300, 300, 300] } as const;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const frame = (app: { lastFrame: () => string | undefined }): string => (app.lastFrame() ?? '').replace(ANSI, '');
/** A left click (press and release on one cell) on the first `text` in the plain frame (SGR, 1-based). */
function click(app: { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } }, text: string): void {
  const lines = frame(app).split('\n');
  const y = lines.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" is not on the screen:\n${frame(app)}`);
  const x = (lines[y] as string).indexOf(text) + 2;
  const at = `${x + 1};${y + 1}`;
  app.stdin.write(`\u001b[<0;${at}M\u001b[<0;${at}m`);
}
const until = (app: { lastFrame: () => string | undefined }, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);

describe('disconnect and recovery in ando ui', () => {
  let dir: string;
  let home: AndoHome;
  let sup: Awaited<ReturnType<typeof runSupervisor>> | undefined;
  let model: TuiModel | undefined;
  let unmount: (() => void) | undefined;
  const start = async () => runSupervisor({ home, version: 'test', runtimes: [new FakeRuntime()], exit: () => {} });
  const mount = async (opts: {
    autostart: boolean;
    onExit?: () => void;
    connect?: ConstructorParameters<typeof TuiModel>[0]['connect'];
    mouse?: boolean;
  }) => {
    const { onExit = () => {}, mouse = false, ...modelOpts } = opts;
    model = new TuiModel({ home, ...OPTS, ...modelOpts });
    await model.start();
    const app = render(
      <TuiApp
        model={model}
        color={false}
        columns={100}
        rows={30}
        onExit={onExit}
        env={{}}
        suspend={async (fn) => fn()}
        {...(mouse ? { mouse: { enabled: true, out: () => {} } } : {})}
      />,
    );
    unmount = app.unmount;
    return app;
  };

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'ando-disc-'));
    home = new AndoHome(path.join(dir, 'home'));
    home.init();
    writeYamlAtomic(home.configPath, ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' }));
    sup = await start();
  });
  afterEach(async () => {
    unmount?.();
    unmount = undefined;
    await model?.stop();
    await sup?.close();
    removeTree(dir);
  });

  it('losing the connection while the supervisor runs shows reconnecting then recovers', async () => {
    const clients: Client[] = [];
    const app = await mount({
      autostart: false,
      connect: async (hm, o) => {
        const c = await Client.connect(hm, o);
        clients.push(c);
        return c;
      },
    });
    await until(app, detailTitle('sessions'));
    clients[0]?.destroySocket();
    await until(app, /reconnecting… attempt 1/);
    expect(frame(app)).not.toMatch(detailTitle('sessions'));
    await until(app, detailTitle('sessions'));
    expect(model?.getSnapshot().connection.status).toBe('connected');
    expect(clients).toHaveLength(2);
  });

  it('with the supervisor stopped the disconnected screen appears; r with autostart reconnects', async () => {
    const app = await mount({ autostart: true });
    await sup?.close();
    await until(app, 'supervisor not running');
    expect(frame(app)).not.toMatch(detailTitle('sessions'));
    // The bar sits under the card; the footer row is the connection's.
    expect(frame(app)).toMatch(/\[r Reconnect\] {2}\[s Start supervisor\] {2}\[\^K more\] {2}\[q\]uit/);
    sup = await start();
    app.stdin.write('r');
    await vi.waitFor(() => expect(model?.getSnapshot().connection.status).toBe('connected'), WAIT);
    await until(app, detailTitle('sessions'));
    expect(frame(app)).not.toContain('supervisor not running');
  });

  it('with autostart off, r on the disconnected screen does not start a supervisor', async () => {
    const app = await mount({ autostart: false });
    await sup?.close();
    await until(app, 'supervisor not running');
    app.stdin.write('r');
    await until(app, '✕ E_SERVER_UNAVAILABLE');
    expect(model?.getSnapshot().connection.status).toBe('disconnected');
    expect(readPid(home)).toBeNull();
    expect(frame(app)).toContain('supervisor not running');
  });

  it('the disconnected card shows the three buttons; Reconnect with autostart off does not start a supervisor; Start supervisor does', async () => {
    const asked: boolean[] = [];
    const app = await mount({
      autostart: false,
      mouse: true,
      // The seam where `ando ui` would spawn a supervisor: an autostart connect starts one in-process instead.
      connect: async (hm, o) => {
        asked.push(o.autostart);
        if (o.autostart && readPid(home) === null) sup = await start();
        return Client.connect(hm, { ...o, autostart: false });
      },
    });
    await until(app, detailTitle('sessions'));
    await sup?.close();
    sup = undefined;
    await until(app, 'supervisor not running');
    await until(app, '[ Reconnect ]  [ Start supervisor ]  [ Quit ]');

    click(app, '[ Reconnect ]');
    await until(app, '✕ E_SERVER_UNAVAILABLE');
    expect(asked.at(-1)).toBe(false);
    expect(model?.getSnapshot().connection.status).toBe('disconnected');
    expect(readPid(home)).toBeNull();

    click(app, '[ Start supervisor ]');
    await vi.waitFor(() => expect(model?.getSnapshot().connection.status).toBe('connected'), WAIT);
    expect(asked.at(-1)).toBe(true);
    expect(readPid(home)).not.toBeNull();
    await until(app, detailTitle('sessions'));
    expect(frame(app)).not.toContain('[ Start supervisor ]');
  });

  it('[ Quit ] on the disconnected card quits', async () => {
    const onExit = vi.fn();
    const app = await mount({ autostart: false, mouse: true, onExit });
    await sup?.close();
    sup = undefined;
    await until(app, '[ Quit ]');
    click(app, '[ Quit ]');
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), WAIT);
  });

  describe('with a detail pane focused', () => {
    const focusSession = async (onExit?: () => void) => {
      const cli = async (argv: string[]) => expect((await runCli(argv, { home })).code).toBe(0);
      await cli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING]);
      await cli(['agent', 'create', 'librarian', '--from', LIBRARIAN]);
      const ws = path.join(dir, 'ws');
      mkdirSync(ws);
      await cli(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
      const app = await mount({ autostart: true, ...(onExit === undefined ? {} : { onExit }) });
      await vi.waitFor(() => expect(model?.getSnapshot().focused).not.toBeNull(), WAIT);
      app.stdin.write('\t');
      await until(app, detailFocused('sessions'));
      return app;
    };

    it('r reconnects after a disconnect and the body returns', async () => {
      const app = await focusSession();
      await sup?.close();
      await until(app, 'supervisor not running');
      sup = await start();
      app.stdin.write('r');
      await vi.waitFor(() => expect(model?.getSnapshot().connection.status).toBe('connected'), WAIT);
      await until(app, detailTitle('sessions'));
      expect(frame(app)).not.toMatch(detailFocused('sessions'));
      expect(frame(app)).not.toContain('supervisor not running');
    });

    it('q quits from the disconnected screen; an open : line and drawer are dropped', async () => {
      const onExit = vi.fn();
      const app = await focusSession(onExit);
      app.stdin.write('\u001b');
      await vi.waitFor(() => expect(frame(app)).not.toMatch(detailFocused('sessions')), WAIT);
      app.stdin.write(':');
      await vi.waitFor(() => expect(frame(app).trimEnd().split('\n').at(-1)).toMatch(/^ando\b/), WAIT);
      await sup?.close();
      await until(app, 'supervisor not running');
      expect(frame(app).trimEnd().split('\n').at(-1)).not.toMatch(/^ando\b/);
      expect(frame(app).trimEnd().split('\n').at(-1)).toMatch(/^(disconnected|reconnecting… attempt \d)\s*$/);
      expect(frame(app)).not.toContain('r reconnect');
      app.stdin.write('q');
      await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), WAIT);
    });
  });
});
