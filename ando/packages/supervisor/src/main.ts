import { readFileSync } from 'node:fs';
import { AndoHome } from '@ando/core';
import { AndoError } from '@ando/protocol';
import { openSupervisorLog, runSupervisor } from './lifecycle.js';

// Entry point of the detached supervisor process. Never writes to stdout: everything goes to logs/supervisor.log.

const EX_SOFTWARE = 70;

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const home = AndoHome.resolve(process.env);
home.init();
const { log } = openSupervisorLog(home);
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const withStack = (err: unknown): Record<string, unknown> =>
  err instanceof Error && process.env['ANDO_DEBUG'] === '1' ? { stack: err.stack } : {};

process.on('uncaughtException', (err) => {
  log('error', `uncaught exception: ${message(err)}`, withStack(err));
  process.exit(EX_SOFTWARE);
});
process.on('unhandledRejection', (reason) => {
  log('error', `unhandled rejection: ${message(reason)}`, withStack(reason));
  process.exit(EX_SOFTWARE);
});

log('info', 'supervisor starting', { pid: process.pid, version: pkg.version, home: home.root });
runSupervisor({ home, version: pkg.version, log }).catch((err: unknown) => {
  log('error', message(err), err instanceof AndoError ? { code: err.code, ...(err.details ?? {}) } : withStack(err));
  process.exit(err instanceof AndoError ? err.exitCode : EX_SOFTWARE);
});
