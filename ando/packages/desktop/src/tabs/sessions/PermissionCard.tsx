import { useState, type KeyboardEvent } from 'react';
import type { InputRequest, InputResponse, PermissionPrompt } from '@ando/protocol';
import { isTypingTarget } from '../../actions/shortcuts.js';
import { toolSummary } from '../../model/event-line.js';
import { age } from '../../model/format.js';

export type CardProps = {
  request: InputRequest;
  now: number;
  /** Another client holds the session: every button is disabled. */
  readOnly: boolean;
  /** The first pending card carries `data-focus="card"` (what `ui.focusCard` moves to). */
  first: boolean;
  /** `model.respond`: true once answered, false after a failure (already a toast). */
  onRespond(request: InputRequest, response: InputResponse): Promise<boolean>;
};

/**
 * The answer in flight: the card's buttons are disabled until it settles, so a double-click answers once. `respond`
 * resolves with whether it was answered.
 */
export function useInFlight(onRespond: CardProps['onRespond'], request: InputRequest) {
  const [busy, setBusy] = useState(false);
  const respond = async (response: InputResponse): Promise<boolean> => {
    setBusy(true);
    try {
      return await onRespond(request, response);
    } finally {
      setBusy(false);
    }
  };
  return { busy, respond };
}

/**
 * A pending permission above the composer: `? permission · Tool · 14s ago`, the command (or the tool's input) in a
 * `<pre>`, and `Allow` (accent fill), `Allow always`, `Deny` (danger), `Deny with message…` (an inline line: Enter
 * denies with it, Esc puts it away). While the card has the focus `a` allows, `A` allows always, `d` denies and `m`
 * opens the message line. The waiting colour is its 3px left edge.
 */
export function PermissionCard({ request, now, readOnly, first, onRespond }: CardProps) {
  const prompt = request.prompt as PermissionPrompt;
  const { busy, respond } = useInFlight(onRespond, request);
  const [message, setMessage] = useState<string | null>(null);
  const disabled = readOnly || busy;

  const allow = (remember: boolean): void => void respond({ kind: 'permission', behavior: 'allow', remember });
  const deny = (): void => void respond({ kind: 'permission', behavior: 'deny', remember: false });
  /** The message line closes once the denial went through; a failure keeps what was typed. */
  const denyWith = (text: string): void => {
    const m = text.trim();
    if (m === '') return;
    void respond({ kind: 'permission', behavior: 'deny', message: m, remember: false }).then((ok) => ok && setMessage(null));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || disabled || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
    switch (e.key) {
      case 'a':
        allow(false);
        break;
      case 'A':
        allow(true);
        break;
      case 'd':
        deny();
        break;
      case 'm':
        setMessage('');
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const command = prompt.input['command'];
  const shown = typeof command === 'string' && command !== '' ? command : toolSummary(prompt.input);
  return (
    <div className="input-card" role="group" aria-label={`permission · ${prompt.tool_name}`} onKeyDown={onKeyDown}>
      <div className="input-card__head">
        <span className="state-waiting">? permission</span>
        <span>{prompt.tool_name}</span>
        <span className="dim">· {age(request.created_at, now)} ago</span>
        <span className="input-card__actions">
          <button type="button" className="btn btn--sm btn--primary" data-focus={first ? 'card' : undefined} disabled={disabled} onClick={() => allow(false)}>
            Allow
          </button>
          <button type="button" className="btn btn--sm" disabled={disabled} onClick={() => allow(true)}>
            Allow always
          </button>
          <button type="button" className="btn btn--sm danger" disabled={disabled} onClick={deny}>
            Deny
          </button>
          <button type="button" className="btn btn--sm" disabled={disabled} onClick={() => setMessage(message ?? '')}>
            Deny with message…
          </button>
        </span>
      </div>
      {prompt.description !== undefined && prompt.description !== '' && <div className="input-card__note dim">{prompt.description}</div>}
      {shown !== '' && <pre className="input-card__pre">{shown}</pre>}
      {message !== null && !readOnly && (
        <input
          className="field-input input-card__message"
          aria-label="Deny message"
          placeholder="What the agent should do instead (Enter denies, Esc cancels)"
          autoFocus
          disabled={busy}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              denyWith(message);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setMessage(null);
            }
          }}
        />
      )}
    </div>
  );
}
