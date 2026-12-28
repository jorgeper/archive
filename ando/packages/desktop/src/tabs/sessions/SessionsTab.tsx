import { SplitPane } from '../../components/SplitPane.js';
import { useSessionsClock } from '../../hooks/useNow.js';
import type { TabProps } from '../types.js';
import { SessionDetail } from './SessionDetail.js';
import { SessionList } from './SessionList.js';

/**
 * The Sessions tab (spec §4.2, mockup tabs-v2-state-colour): the session list on the left and the selected session
 * on the right (with its inspector as a third column inside it). One clock for both sides (`useSessionsClock`).
 */
export function SessionsTab(props: TabProps) {
  const now = useSessionsClock(props.snapshot);
  return (
    <SplitPane id="sessions" initial={0.4} min={[320, 420]}>
      {[<SessionList key="list" {...props} now={now} />, <SessionDetail key="detail" {...props} now={now} />]}
    </SplitPane>
  );
}
