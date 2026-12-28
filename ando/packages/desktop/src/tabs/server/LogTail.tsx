import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ServerLogResult } from '@ando/protocol';
import type { ActionContext } from '../../actions/registry.js';
import type { DesktopModel } from '../../model/model.js';
import { ActionButton } from '../small-shared.js';

export const LOG_TAIL_LINES = 200;
export const LOG_REFRESH_MS = 5000;
/** How close to the bottom (px) still counts as at the bottom, so a refresh follows. */
const SLACK = 4;

export type LogTailProps = { log: ServerLogResult | null; model: DesktopModel; ctx: ActionContext };

/**
 * The supervisor log's last 200 lines (mono 11px, newest at the bottom; a refresh follows the bottom only while the
 * view is scrolled there, so reading older lines is not interrupted), reloaded every 5 s
 * while it is mounted (the Server tab is showing) and the window is visible; the interval goes with the tab.
 * `Open log file` (`server.openLog`) opens `log.path` with the system's default app.
 */
export function LogTail({ log, model, ctx }: LogTailProps) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const latest = useRef(model);
  latest.current = model;

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void latest.current.loadLog();
    }, LOG_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const lines = log === null ? [] : log.lines.slice(-LOG_TAIL_LINES);
  useLayoutEffect(() => {
    const el = box.current;
    if (el !== null && follow.current) el.scrollTop = el.scrollHeight;
  }, [log]);
  /** Reads where the scroll is: at the bottom the next refresh follows. */
  const onScroll = (): void => {
    const el = box.current;
    if (el !== null) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= SLACK;
  };

  return (
    <div className="server-log">
      <div className="server-log__head">
        <span className="dim mono server-log__path">{log?.path ?? 'loading…'}</span>
        {log !== null && <ActionButton id="server.openLog" ctx={ctx} label="Open log file" />}
      </div>
      <div ref={box} className="server-log__lines mono" role="log" aria-label="Log lines" onScroll={onScroll}>
        {log !== null && lines.length === 0 && <div className="dim">the log is empty</div>}
        {lines.map((line, i) => (
          <div key={i} className="server-log__line">
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}
