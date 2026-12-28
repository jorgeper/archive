import type { AgentRecord } from '@ando/protocol';
import { describeError } from '../../actions/common.js';
import type { ActionContext } from '../../actions/registry.js';
import { parseYaml, toYaml } from './form.js';

/*
 * The editor hand-off (`agents.editYaml`): one watched temp copy at a time. A new hand-off stops the previous watch,
 * the first successful update from the copy stops it, and so do a successful form Save of that agent, selecting
 * another agent on the Agents tab (`stopEditingUnless`) and a change of Ando home (the shell calls `stopEditing`).
 * A watch that ended ignores every later save of its copy.
 */

export const STALE_COPY = 'agent changed since the editor opened; press e again';

/** `version` and `home`: the agent record and home the copy was made from; `busy` while its update is in flight. */
type Watch = { agentId: string; version: number; home: string; busy: boolean; stop: (() => void) | null };
let current: Watch | null = null;

function end(w: Watch): void {
  if (current === w) current = null;
  const stop = w.stop;
  w.stop = null;
  stop?.();
}

/** Ends the watch under way, if any. */
export function stopEditing(): void {
  if (current !== null) end(current);
}

/** Ends the watch under way unless it is `agentId`'s (the Agents tab's selection moved to another agent). */
export function stopEditingUnless(agentId: string | null): void {
  if (current !== null && current.agentId !== agentId) end(current);
}

/** The agent whose copy is being watched, or null. */
export function editingAgent(): string | null {
  return current?.agentId ?? null;
}

/**
 * Opens `agent`'s definition as `<name>.yaml` in the user's editor. Each save is parsed (`parseYaml`); a valid one
 * goes through `model.updateAgent` (toast `updated <name> from the editor`) and ends the watch; an invalid one, or a
 * supervisor refusal, is an err toast `E_VALIDATION: <name>.yaml: <issues>` and the watch goes on. A terminal
 * `$EDITOR` (no terminal to run in) opens the default app instead, with an info toast naming it.
 */
export async function editYaml(ctx: ActionContext, agent: AgentRecord): Promise<void> {
  stopEditing();
  const name = agent.definition.name;
  const file = `${name}.yaml`;
  const watch: Watch = { agentId: agent.id, version: agent.version, home: ctx.model.getSnapshot().home, busy: false, stop: null };
  current = watch;
  const live = (): boolean => current === watch;
  const onChange = (text: string): void => {
    if (!live()) return;
    if (watch.busy) return ctx.ui.toast('info', `${file}: still applying the previous save`);
    const now = ctx.model.getSnapshot();
    const record = now.agents.find((a) => a.id === watch.agentId);
    // The copy is a whole definition: saving it over a newer version (a form Save, another client) would revert that.
    if (now.home !== watch.home || record === undefined || record.version !== watch.version) {
      end(watch);
      return ctx.ui.toast('err', `E_CONFLICT: ${file}: ${STALE_COPY}`);
    }
    const res = parseYaml(text);
    if (!res.ok) return ctx.ui.toast('err', `E_VALIDATION: ${file}: ${res.error}`);
    watch.busy = true;
    ctx.model.updateAgent(agent.id, res.def, `updated ${res.def.name} from the editor`).then(
      () => {
        if (live()) end(watch);
      },
      (err: unknown) => {
        watch.busy = false;
        ctx.ui.toast('err', `${describeError(err)} (${file})`);
      },
    );
  };
  let stop: () => void;
  try {
    stop = await ctx.ui.native.editInEditor(file, toYaml(agent.definition), onChange, (command) =>
      ctx.ui.toast('info', `opened with the default app: ${command} needs a terminal`),
    );
  } catch (err) {
    if (live()) current = null;
    throw err;
  }
  // Replaced or ended while the editor was opening: stop this watcher at once.
  if (live()) watch.stop = stop;
  else stop();
}
