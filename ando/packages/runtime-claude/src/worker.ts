/**
 * Entry point of the forked Claude worker (`ClaudeRuntime` forks this file). Not exported from the package
 * index: importing it outside a forked child (no IPC channel) does nothing.
 */
import type { WorkerCommand, WorkerEvent } from './worker-protocol.js';
import { runWorker } from './worker-loop.js';

const FLUSH_TIMEOUT_MS = 2000;

function main(): void {
  let inflight = 0;
  let exitCode: number | null = null;
  const maybeExit = (): void => {
    if (exitCode !== null && inflight === 0) process.exit(exitCode);
  };
  const post = (ev: WorkerEvent): void => {
    if (!process.connected || process.send === undefined) return;
    inflight++;
    process.send(ev, undefined, {}, () => {
      inflight--;
      maybeExit();
    });
  };

  let command: ((cmd: WorkerCommand) => void) | null = null;
  const worker = runWorker({
    port: {
      post,
      onCommand: (listener) => {
        command = listener;
        process.on('message', (m) => listener(m as WorkerCommand));
      },
      exit: (code) => {
        exitCode = code;
        setTimeout(() => process.exit(code), FLUSH_TIMEOUT_MS).unref();
        setImmediate(maybeExit);
      },
    },
  });

  // Posts a redacted `fatal`, fails any open turn, and exits 1 through the port (a no-op if already exiting).
  const die = (err: unknown): void => worker.crash(err);
  process.on('uncaughtException', die);
  process.on('unhandledRejection', die);
  // The parent is gone: nobody can stop us or read our output. Stop as if asked, so the SDK child is closed.
  process.on('disconnect', () => {
    if (command !== null) command({ t: 'stop' });
    else process.exit(0);
  });
}

if (process.send !== undefined) main();
