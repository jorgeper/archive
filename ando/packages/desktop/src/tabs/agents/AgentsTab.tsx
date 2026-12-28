import { useEffect, useRef } from 'react';
import { SplitPane } from '../../components/SplitPane.js';
import { useSessionsClock } from '../../hooks/useNow.js';
import type { TabProps } from '../types.js';
import { AgentDetail } from './AgentDetail.js';
import { AgentList } from './AgentList.js';
import { stopEditingUnless } from './editor.js';

/**
 * The Agents tab (spec §4.3, mockup tabs-v2-state-colour "Agents"): the agent list on the left, the selected agent
 * (header, form, sub-tabs) on the right. Selecting another agent ends the editor hand-off of the previous one.
 */
export function AgentsTab(props: TabProps) {
  const now = useSessionsClock(props.snapshot);
  const selected = props.snapshot.selected.agents;
  const shown = useRef(selected);
  useEffect(() => {
    if (shown.current === selected) return;
    shown.current = selected;
    stopEditingUnless(selected);
  }, [selected]);
  return (
    <SplitPane id="agents" initial={0.35} min={[320, 420]}>
      {[<AgentList key="list" {...props} now={now} />, <AgentDetail key="detail" {...props} now={now} />]}
    </SplitPane>
  );
}
