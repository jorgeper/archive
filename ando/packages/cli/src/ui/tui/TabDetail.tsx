import { Text } from 'ink';
import { AgentDetail } from './AgentDetail.js';
import { InboxDetail } from './InboxDetail.js';
import { McpDetail } from './McpDetail.js';
import type { TuiModel, TuiSnapshot } from './model.js';
import { ServerDetail } from './ServerDetail.js';
import { type DetailLanding, SessionView } from './SessionView.js';
import { SkillDetail } from './SkillDetail.js';
import { tone } from './theme.js';

export type TabDetailProps = {
  snap: TuiSnapshot;
  model: TuiModel;
  /** The detail pane's width and the body's height (the pane title takes one line of it). */
  width: number;
  height: number;
  color: boolean;
  /** The detail has focus and no popup is open: the pane owns the keyboard. */
  keyboard: boolean;
  info: boolean;
  onInfo: (open: boolean) => void;
  /** Esc hands the keyboard back to the list pane; Tab moves it on (`next`: the header, §11.2). */
  onLeave: (to?: 'next' | 'prev') => void;
  /** Where the session view's keyboard lands (the card or the composer) when an action asks. */
  land?: DetailLanding;
};

/** The detail pane's content for the current tab's selection, or a dim placeholder. */
export function TabDetail({ snap, model, width, height, color, keyboard, info, onInfo, onLeave, land }: TabDetailProps) {
  const selected = snap.selected[snap.tab];
  const placeholder = <Text {...tone(color, 'dim')}>{selected === null ? 'nothing selected' : `selected ${selected}`}</Text>;
  switch (snap.tab) {
    case 'sessions': {
      const item = snap.focused === null ? undefined : snap.sessions.find((x) => x.id === snap.focused?.sessionId);
      return snap.focused !== null && item !== undefined ? (
        <SessionView
          key={snap.focused.sessionId}
          model={model}
          focused={snap.focused}
          item={item}
          width={width - 2}
          height={Math.max(1, height - 1)}
          color={color}
          keyboard={keyboard}
          info={info}
          onInfo={onInfo}
          onLeave={onLeave}
          {...(land === undefined ? {} : { land })}
        />
      ) : (
        placeholder
      );
    }
    case 'agents': {
      const agent = snap.agents.find((a) => a.id === selected);
      return agent === undefined ? (
        placeholder
      ) : (
        <AgentDetail
          key={agent.id}
          model={model}
          agent={agent}
          sessions={snap.sessions}
          memory={snap.memory?.agentId === agent.id ? snap.memory.entries : null}
          height={height - 1}
          color={color}
          keyboard={keyboard}
          onLeave={onLeave}
        />
      );
    }
    case 'inbox': {
      const request = snap.inbox.find((r) => r.id === selected);
      return request === undefined ? (
        placeholder
      ) : (
        <InboxDetail
          key={request.id}
          model={model}
          request={request}
          session={snap.sessions.find((x) => x.id === request.session_id)}
          focused={snap.focused}
          width={width - 2}
          color={color}
          keyboard={keyboard}
          onLeave={onLeave}
        />
      );
    }
    case 'skills':
      return snap.detail.skill?.name === selected && snap.detail.skill !== null ? <SkillDetail skill={snap.detail.skill} agents={snap.agents} color={color} /> : placeholder;
    case 'mcp':
      return snap.detail.mcp?.name === selected && snap.detail.mcp !== null ? <McpDetail mcp={snap.detail.mcp} agents={snap.agents} color={color} /> : placeholder;
    case 'server':
      return <ServerDetail status={snap.server.status} auth={snap.server.auth} connection={snap.connection} color={color} />;
  }
}
