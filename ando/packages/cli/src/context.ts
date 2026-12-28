import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { Command } from 'commander';
import { AndoHome } from '@ando/core';
import { Client } from './client/connection.js';
import { Output } from './output.js';
import type { Theme } from './ui/theme.js';

export type Streams = { stdout: Writable; stderr: Writable; /** Injected stdin (tests); defaults to `process.stdin`. */ stdin?: Readable };

/** The program-wide global options (`ando --json --no-color --no-autostart --home P --request-id K`). */
export type GlobalOpts = { json: boolean; color: boolean; autostart: boolean; home?: string; requestId?: string };

export type Ctx = {
  home: AndoHome;
  json: boolean;
  color: boolean;
  interactive: boolean;
  autostart: boolean;
  /** `--request-id`: the idempotency key for mutating calls. */
  requestId?: string;
  env: NodeJS.ProcessEnv;
  streams: Streams;
  theme: Theme;
  /** Connects once (autostarting unless `--no-autostart`) and caches the client. */
  client: () => Promise<Client>;
  /** `{ idempotencyKey }` for mutations when `--request-id` was given. */
  mutation: () => { idempotencyKey?: string };
  out: Output;
  close: () => void;
};

/** Reads commander's untyped option bag into `GlobalOpts`. */
export function readGlobalOpts(o: Record<string, unknown>): GlobalOpts {
  const g: GlobalOpts = { json: o['json'] === true, color: o['color'] !== false, autostart: o['autostart'] !== false };
  if (typeof o['home'] === 'string' && o['home'] !== '') g.home = o['home'];
  if (typeof o['requestId'] === 'string' && o['requestId'] !== '') g.requestId = o['requestId'];
  return g;
}

export function createCtx(g: GlobalOpts, deps: { streams: Streams; env: NodeJS.ProcessEnv; isTTY: boolean; color?: boolean; client?: Client }): Ctx {
  const { env, isTTY, streams } = deps;
  const home = AndoHome.resolve({ ...env, ...(g.home === undefined ? {} : { ANDO_HOME: path.resolve(g.home) }) });
  const color = g.color && env['NO_COLOR'] === undefined && (deps.color ?? isTTY) && !g.json;
  let ctxEnv = env;
  if (!color && env['NO_COLOR'] === undefined) {
    // A caller that supplies `color` (the ui's `:` runner) shares its process: never mutate it.
    // clack (spinner, confirm) colors through util.styleText, which only honors the NO_COLOR env var.
    if (deps.color === undefined) process.env['NO_COLOR'] = '1';
    ctxEnv = { ...env, NO_COLOR: '1' };
  }
  const out = new Output({ json: g.json, stdout: streams.stdout, stderr: streams.stderr, color, debug: ctxEnv['ANDO_DEBUG'] === '1' });
  let connecting: Promise<Client> | null = null;
  let connected: Client | null = null;
  const injected = deps.client;
  const ctx: Ctx = {
    home,
    json: g.json,
    color,
    interactive: isTTY && !g.json,
    autostart: g.autostart,
    env: ctxEnv,
    streams,
    theme: out.theme,
    out,
    client: () => {
      if (injected !== undefined) return Promise.resolve(injected);
      connecting ??= Client.connect(home, { autostart: g.autostart, clientName: 'cli' }).then((c) => {
        connected = c;
        return c;
      });
      return connecting;
    },
    mutation: () => (g.requestId === undefined ? {} : { idempotencyKey: g.requestId }),
    close: () => {
      connected?.close();
      connected = null;
    },
  };
  if (g.requestId !== undefined) ctx.requestId = g.requestId;
  return ctx;
}

/** Builds the Ctx for the invoking command, runs `fn`, reports any error and always closes the client. */
export type Runner = (cmd: Command, fn: (ctx: Ctx) => Promise<void>) => Promise<void>;
