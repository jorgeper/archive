import { makeTheme, type Theme } from './ui/theme.js';

export type OutputOptions = {
  json: boolean;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  color: boolean;
  /** Print stacks of unexpected errors (`ANDO_DEBUG=1`). */
  debug?: boolean;
};

const withNewline = (s: string): string => (s.endsWith('\n') ? s : `${s}\n`);

/**
 * The only writer of the CLI. Results go to stdout (one JSON value under `--json`, else the human rendering);
 * warnings, info and errors go to stderr only, so `--json` stdout always parses.
 */
export class Output {
  readonly json: boolean;
  readonly color: boolean;
  readonly debug: boolean;
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  readonly theme: Theme;

  constructor(opts: OutputOptions) {
    this.json = opts.json;
    this.color = opts.color && !opts.json;
    this.debug = opts.debug === true;
    this.stdout = opts.stdout;
    this.stderr = opts.stderr;
    this.theme = makeTheme(this.color);
  }

  /** A command's result: `JSON.stringify(value)` under `--json`, else `human()`. */
  result(value: unknown, human: () => string): void {
    if (this.json) this.stdout.write(`${JSON.stringify(value)}\n`);
    else this.stdout.write(withNewline(human()));
  }

  /** One streamed line: an NDJSON record under `--json`, else `human()`. */
  line(ndjson: unknown, human: () => string): void {
    this.result(ndjson, human);
  }

  warn(msg: string): void {
    if (this.json) this.stderr.write(`warn: ${msg}\n`);
    else this.stderr.write(`${this.theme.warn(`${this.theme.symbol.warning} ${msg}`)}\n`);
  }

  info(msg: string): void {
    if (this.json) this.stderr.write(`info: ${msg}\n`);
    else this.stderr.write(`${this.theme.dim(`${this.theme.symbol.info} ${msg}`)}\n`);
  }
}
