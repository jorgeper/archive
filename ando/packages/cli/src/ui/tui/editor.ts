import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SuspendTerminal } from 'ink';

export type EditResult = { kind: 'unchanged' } | { kind: 'changed'; text: string } | { kind: 'error'; message: string };

/**
 * Opens `initial` in `$EDITOR` (split on whitespace: `code --wait` works) with the terminal handed over. An unset
 * `$EDITOR`, an editor that cannot start, or one that exits non-zero (the `:cq` convention) is an error and nothing
 * is read back; an unchanged file is `unchanged`.
 */
export async function editYamlInEditor(suspend: SuspendTerminal, env: NodeJS.ProcessEnv, initial: string): Promise<EditResult> {
  const [editor, ...args] = (env['EDITOR'] ?? '').trim().split(/\s+/);
  if (editor === undefined || editor === '') return { kind: 'error', message: 'set $EDITOR or use :agent update NAME --from FILE' };
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-edit-'));
  const file = path.join(dir, 'agent.yaml');
  try {
    writeFileSync(file, initial);
    let res: ReturnType<typeof spawnSync> | undefined;
    await suspend(async () => {
      res = spawnSync(editor, [...args, file], { stdio: 'inherit', shell: false });
    });
    if (res?.error !== undefined) return { kind: 'error', message: `E_VALIDATION: could not run editor "${editor}": ${res.error.message}` };
    if (res?.status !== 0) return { kind: 'error', message: `editor exited with status ${String(res?.status ?? res?.signal)}; nothing applied` };
    const text = readFileSync(file, 'utf8');
    return text === initial ? { kind: 'unchanged' } : { kind: 'changed', text };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
