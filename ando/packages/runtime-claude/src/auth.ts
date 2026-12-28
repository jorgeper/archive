import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { AuthStatus } from '@ando/core';
import { z } from 'zod';

const LOGIN_HINT = 'Run `claude login` (or `ando auth setup`) to sign in with your Claude subscription.';
const PROBE_TIMEOUT_MS = 15_000;

/**
 * Path of the Claude binary bundled with the Agent SDK (its per-platform optional dependency),
 * or `ANDO_CLAUDE_BINARY` when set. Returns null unless the chosen path is an existing file.
 */
export function resolveClaudeBinary(env: NodeJS.ProcessEnv): string | null {
  try {
    const binary =
      env.ANDO_CLAUDE_BINARY ||
      createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')).resolve(
        `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`,
      );
    return fs.statSync(binary).isFile() ? binary : null;
  } catch {
    return null;
  }
}

const optionalString = z.string().nullish().catch(null);
const ProbeSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: optionalString,
  subscriptionType: optionalString,
  planTier: optionalString,
  loginExpiresAt: z
    .union([z.string(), z.number().transform((ms) => {
        const date = new Date(ms);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
      })])
    .nullish()
    .catch(null),
});

const unavailable = (reason: string): AuthStatus => ({
  runtime: 'claude-code',
  logged_in: false,
  source: 'unavailable',
  account: null,
  plan: null,
  expires_at: null,
  instructions: `Could not check Claude login: ${reason}. ${LOGIN_HINT}`,
});

type ProbeResult = { ok: true; stdout: string; exitCode: number } | { ok: false; reason: string };

/**
 * Runs `<binary> auth status`. A non-zero exit still yields stdout: a logged-out probe may exit 1 with
 * valid JSON. The timeout is enforced by our own timer plus SIGKILL, so a child that ignores SIGTERM
 * (or leaves its stdio open) cannot stall the probe. Failure reasons never include the child's output.
 */
function runProbe(binary: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child: ReturnType<typeof execFile> | undefined;
    const timer = setTimeout(() => {
      settle({ ok: false, reason: `\`claude auth status\` timed out after ${timeoutMs} ms` });
      child?.kill('SIGKILL');
    }, timeoutMs);
    try {
      child = execFile(binary, ['auth', 'status'], { env, encoding: 'utf8', maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (!err) return settle({ ok: true, stdout, exitCode: 0 });
        const e = err as NodeJS.ErrnoException & { code?: string | number | null; signal?: NodeJS.Signals | null };
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return settle({ ok: false, reason: '`claude auth status` output too large' });
        if (typeof e.code === 'number') return settle({ ok: true, stdout, exitCode: e.code });
        settle({ ok: false, reason: `could not run ${binary} (${e.code ?? e.signal ?? 'unknown error'})` });
      });
    } catch (err) {
      settle({ ok: false, reason: `could not run ${binary} (${(err as NodeJS.ErrnoException).code ?? 'spawn error'})` });
    }
  });
}

/**
 * Login status of the Claude subscription, from the bundled binary's `auth status` JSON.
 * Output with a boolean `loggedIn` is mapped whatever the exit code. Never throws: resolution or
 * spawn failure, timeout, or unparsable output yields `logged_in: false, source: 'unavailable'`.
 *
 * A fallback via the SDK's `startup()` + `accountInfo()` was considered and deliberately skipped:
 * it starts a full Claude session just to read account info.
 */
export async function claudeAuthStatus(env: NodeJS.ProcessEnv = process.env, timeoutMs = PROBE_TIMEOUT_MS): Promise<AuthStatus> {
  const binary = resolveClaudeBinary(env);
  if (binary === null) {
    return unavailable(
      env.ANDO_CLAUDE_BINARY
        ? 'ANDO_CLAUDE_BINARY does not point at a file'
        : `the Claude binary for ${process.platform}-${process.arch} was not found`,
    );
  }
  const result = await runProbe(binary, env, timeoutMs);
  if (!result.ok) return unavailable(result.reason);
  let parsed: z.infer<typeof ProbeSchema>;
  try {
    parsed = ProbeSchema.parse(JSON.parse(result.stdout));
  } catch {
    return unavailable(
      result.exitCode === 0
        ? '`claude auth status` printed unexpected output'
        : `\`claude auth status\` exited with code ${result.exitCode} without a status`,
    );
  }
  return {
    runtime: 'claude-code',
    logged_in: parsed.loggedIn,
    source: parsed.authMethod ?? (parsed.loggedIn ? 'unknown' : 'none'),
    account: null,
    plan: parsed.planTier ?? parsed.subscriptionType ?? null,
    expires_at: parsed.loginExpiresAt ?? null,
    instructions: parsed.loggedIn ? '' : LOGIN_HINT,
  };
}
