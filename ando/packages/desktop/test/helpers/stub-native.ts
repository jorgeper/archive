import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { Native, Probe, ReadyInfo } from '../../src/native/native.js';
import { type NodeTransport, nodeTransport } from './node-transport.js';

export type StubNative = Native & {
  /** Arguments of every recorded call, by method name. */
  calls: Record<string, unknown[][]>;
  /** Every transport `connect` opened, oldest first. */
  transports: NodeTransport[];
  /** What `isFocused` answers (default true). */
  focused: boolean;
};

function probeSocket(socketPath: string): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const s = net.connect(socketPath);
    s.once('connect', () => {
      s.destroy();
      resolve('ok');
    });
    s.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') resolve('refused');
      else if (err.code === 'ENOENT') resolve('missing');
      else reject(err);
    });
  });
}

/**
 * A Node `Native` over a real home: `ready` reads `run/ready`, `probe` really probes, `connect` opens a
 * `NodeTransport`, `startSupervisor` runs `restart` (a throw is `{ok: false, error}`; none configured is a
 * failure too). Dialogs answer the configured paths; notify/badge/editor/clipboard only record; there is no app menu.
 */
export function stubNative(h: { home: string; socketPath: string; restart?: () => Promise<void>; folder?: string; file?: string }): StubNative {
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string, args: unknown[]): void => {
    (calls[name] ??= []).push(args);
  };
  const stub: StubNative = {
    calls,
    transports: [],
    focused: true,
    defaultHome: async () => h.home,
    ready: async (home) => {
      try {
        return JSON.parse(await readFile(path.join(home, 'run', 'ready'), 'utf8')) as ReadyInfo;
      } catch {
        return null;
      }
    },
    probe: (socketPath) => probeSocket(socketPath),
    connect: async (socketPath) => {
      const t = await nodeTransport(socketPath);
      stub.transports.push(t);
      return t;
    },
    startSupervisor: async (home) => {
      record('startSupervisor', [home]);
      if (h.restart === undefined) return { ok: false, error: 'ando: command not found' };
      try {
        await h.restart();
        return { ok: true, output: 'supervisor started' };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    pickFolder: async (opts) => {
      record('pickFolder', [opts]);
      return h.folder ?? null;
    },
    pickFile: async (opts) => {
      record('pickFile', [opts]);
      return h.file ?? null;
    },
    readTextFile: (p) => readFile(p, 'utf8'),
    editInEditor: async (name, text) => {
      record('editInEditor', [name, text]);
      return () => record('stopEdit', [name]);
    },
    notify: async (title, body) => record('notify', [title, body]),
    isFocused: async () => stub.focused,
    setBadge: async (count) => record('setBadge', [count]),
    openPath: async (p) => record('openPath', [p]),
    copyText: async (text) => record('copyText', [text]),
    platform: () => 'macos',
    onAppMenu: () => () => {},
  };
  return stub;
}
