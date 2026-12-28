import type { Connection } from '../model/snapshot.js';

/** The badge text and its state colour for each connection state; a disconnect's reason is the tooltip. */
function view(c: Connection): { text: string; state: string; title?: string } {
  switch (c.status) {
    case 'connected':
      return { text: '● connected', state: 'running' };
    case 'reconnecting':
      return { text: `○ reconnecting… ${c.attempt}`, state: 'waiting' };
    case 'starting':
      return { text: '○ starting supervisor…', state: 'waiting' };
    case 'connecting':
      return { text: '○ connecting…', state: 'idle' };
    case 'disconnected':
      return { text: '○ supervisor not running', state: 'failed', title: c.reason };
  }
}

export function ConnectionBadge({ connection }: { connection: Connection }) {
  const v = view(connection);
  return (
    <span className={`connection state-${v.state}`} title={v.title} role="status">
      {v.text}
    </span>
  );
}
