import type { AgentRecord } from '@ando/protocol';
import { findAction, runAction, type ActionContext } from '../../../actions/registry.js';
import { toYaml, UNSHOWN_FIELDS } from '../form.js';

/**
 * The definition as YAML, read-only (`toYaml`), with the fields the form does not show named above it;
 * `Open in editor` runs `agents.editYaml` (a watched temp copy, validated on each save).
 */
export function AgentYaml({ agent, ctx }: { agent: AgentRecord; ctx: (selected?: string | null) => ActionContext }) {
  return (
    <div className="agent-yaml">
      <div className="agent-subbar">
        <span className="dim">Not in the form (edit them here): {UNSHOWN_FIELDS.join(', ')}</span>
        <span className="agent-subbar__actions">
          <button type="button" className="btn btn--sm" onClick={() => void runAction(findAction('agents.editYaml'), ctx(agent.id))}>
            Open in editor
          </button>
        </span>
      </div>
      <pre className="agent-pre mono">{toYaml(agent.definition)}</pre>
    </div>
  );
}
