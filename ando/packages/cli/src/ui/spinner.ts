import { spinner } from '@clack/prompts';
import type { Ctx } from '../context.js';

/** Runs `fn` under a clack spinner when interactive (never under `--json` or without a TTY), else plainly. */
export async function withSpinner<T>(ctx: Ctx, label: string, fn: () => Promise<T>): Promise<T> {
  if (!ctx.interactive) return fn();
  const s = spinner({ output: ctx.streams.stdout, withGuide: false });
  s.start(label);
  try {
    const v = await fn();
    s.stop(label);
    return v;
  } catch (err) {
    s.error(err instanceof Error ? err.message : String(err));
    throw err;
  }
}
