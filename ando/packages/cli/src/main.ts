import { ExitSignal, exitWith } from './errors.js';
import { Output } from './output.js';
import { buildProgram } from './program.js';

const exitCodeOf = (err: unknown): number | null => (err instanceof ExitSignal ? err.code : null);

try {
  await buildProgram().parseAsync(process.argv);
} catch (err) {
  // Commands end by throwing ExitSignal; setting exitCode (not process.exit) lets stdout/stderr drain.
  const code = exitCodeOf(err);
  if (code !== null) process.exitCode = code;
  else {
    const out = new Output({ json: process.argv.includes('--json'), stdout: process.stdout, stderr: process.stderr, color: false });
    try {
      exitWith(err, out);
    } catch (final) {
      process.exitCode = exitCodeOf(final) ?? 1;
    }
  }
}
