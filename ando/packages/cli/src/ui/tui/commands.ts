import { Writable } from 'node:stream';
import type { AndoHome } from '@ando/core';
import { AndoError } from '@ando/protocol';
import type { Client } from '../../client/connection.js';
import { buildProgram } from '../../program.js';
import { cliCommandNames } from './actions/parity.js';

/** Splits a `:` line into argv. Single quotes are literal; double quotes allow `\"` and `\\`; bare `\x` escapes `x`. */
export function tokenize(line: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote === '"') {
      const next = line[i + 1];
      if (c === '"') quote = null;
      else if (c === '\\' && (next === '"' || next === '\\')) {
        cur += next;
        i++;
      } else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inToken = true;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      inToken = true;
    } else if (/\s/.test(c)) {
      if (inToken) tokens.push(cur);
      cur = '';
      inToken = false;
    } else {
      cur += c;
      inToken = true;
    }
  }
  if (quote !== null) throw new AndoError('E_VALIDATION', 'unterminated quote in command');
  if (inToken) tokens.push(cur);
  return tokens[0] === 'ando' ? tokens.slice(1) : tokens;
}

let topLevel: ReadonlySet<string> | null = null;
/** The top-level command names of the program the `:` runner runs (`session`, `agent`, `ui`, ...), built once. */
export function cliCommandWords(): ReadonlySet<string> {
  topLevel ??= new Set(cliCommandNames(buildProgram({ isTTY: false })).map((name) => name.split(' ')[0] as string));
  return topLevel;
}

const FOLLOW_REFUSING = new Set(['observe', 'events', 'send']);

/** Drops global options (`--json`, `--home <p>`, ...) wherever they appear; commander accepts them at any position. */
function skipGlobalOptions(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i] as string;
    if (t === '--json' || t === '--no-color' || t === '--no-autostart') continue;
    if (t === '--home' || t === '--request-id') {
      i += 1;
      continue;
    }
    if (t.startsWith('--home=') || t.startsWith('--request-id=')) continue;
    out.push(t);
  }
  return out;
}

/** A one-line reason a command cannot run inside the ui, or null when it is allowed. */
export function refusalFor(argv: string[]): string | null {
  const rest = skipGlobalOptions(argv);
  const [a, b] = rest;
  if (a === 'ui') return '`ui` is already running';
  if (a === 'attach' || (a === 'session' && b === 'attach')) return '`attach` needs the terminal; the session view is already live';
  if (a === 'init') return '`init` is not available inside the ui';
  if (a === 'server' && b === 'stop') return '`server stop` would disconnect the ui; use S on the Server tab';
  if (rest.includes('--follow') && (a === 'events' || (a === 'session' && b !== undefined && FOLLOW_REFUSING.has(b)))) {
    return '`--follow` needs the terminal; the ui already streams events';
  }
  if (a === 'memory' && b === 'write' && !rest.some((t) => t === '--file' || t.startsWith('--file='))) return '`memory write` needs --file inside the ui (no stdin)';
  return null;
}

export type CommandResult = { argv: string[]; code: number; stdout: string; stderr: string; refused: string | null };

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

/** Runs one CLI line through the real program in-process, sharing `deps.client` and capturing its output. */
export async function runCommand(line: string, deps: { client: Client; home: AndoHome; env: NodeJS.ProcessEnv }): Promise<CommandResult> {
  let argv: string[];
  try {
    argv = tokenize(line);
  } catch (err) {
    const e = err instanceof AndoError ? err : new AndoError('E_VALIDATION', String(err));
    return { argv: [], code: 2, stdout: '', stderr: `error[${e.code}]: ${e.message}`, refused: null };
  }
  const refused = refusalFor(argv);
  if (refused !== null) return { argv, code: 2, stdout: '', stderr: '', refused };
  const stdout = new Collector();
  const stderr = new Collector();
  const program = buildProgram({
    streams: { stdout, stderr },
    env: { ...deps.env, ANDO_HOME: deps.home.root },
    isTTY: false,
    color: true,
    client: deps.client,
    exit: (code) => {
      throw new ExitCalled(code);
    },
  });
  let code = 0;
  try {
    await program.parseAsync(['node', 'ando', ...argv]);
  } catch (err) {
    if (err instanceof ExitCalled) code = err.code;
    else {
      code = 1;
      stderr.text += err instanceof Error ? err.message : String(err);
    }
  }
  return { argv, code, stdout: stdout.text, stderr: stderr.text, refused: null };
}
