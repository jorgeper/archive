import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { AndoHome, ConfigSchema, removeTree, writeYamlAtomic } from '@ando/core';
import { FakeRuntime } from '@ando/runtime-fake';
import { runSupervisor } from '@ando/supervisor';
import { buildProgram } from '../../src/program.js';

export type CliResult = { code: number; stdout: string; stderr: string };

class Collector extends Writable {
  text = '';
  override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (err?: Error | null) => void): void {
    this.text += chunk.toString();
    cb();
  }
}

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

/** Runs the CLI in-process against `home` with captured streams, no TTY and no color. */
export async function runCli(argv: string[], opts: { home: AndoHome; env?: Record<string, string>; stdin?: string | Readable }): Promise<CliResult> {
  const stdout = new Collector();
  const stderr = new Collector();
  const program = buildProgram({
    streams: { stdout, stderr, ...(opts.stdin === undefined ? {} : { stdin: typeof opts.stdin === 'string' ? Readable.from([opts.stdin]) : opts.stdin }) },
    env: { ...process.env, ANDO_HOME: opts.home.root, NO_COLOR: '1', ...opts.env },
    isTTY: false,
    exit: (code) => {
      throw new ExitCalled(code);
    },
  });
  let code = 0;
  try {
    await program.parseAsync(['node', 'ando', ...argv]);
  } catch (err) {
    if (err instanceof ExitCalled) code = err.code;
    else throw err;
  }
  return { code, stdout: stdout.text, stderr: stderr.text };
}

export type Harness = {
  home: AndoHome;
  runCli: (argv: string[], opts?: { env?: Record<string, string>; stdin?: string | Readable }) => Promise<CliResult>;
  close: () => Promise<void>;
};

/** A tmp home with an in-process supervisor on the fake runtime (`default_harness: fake`). */
export async function startHarness(): Promise<Harness> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-cli-'));
  const home = new AndoHome(path.join(dir, 'home'));
  home.init();
  writeYamlAtomic(home.configPath, ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' }));
  const sup = await runSupervisor({ home, version: 'test', runtimes: [new FakeRuntime()], exit: () => {} });
  return {
    home,
    runCli: (argv, o = {}) => runCli(argv, { home, ...(o.env === undefined ? {} : { env: o.env }), ...(o.stdin === undefined ? {} : { stdin: o.stdin }) }),
    close: async () => {
      await sup.close();
      removeTree(dir);
    },
  };
}
