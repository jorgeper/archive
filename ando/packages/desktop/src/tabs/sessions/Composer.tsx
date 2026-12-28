import { useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { MAX_ATTACHMENTS_PER_TURN } from '@ando/protocol';
import { cls } from '../../components/cls.js';
import { clockTime } from '../../model/format.js';
import type { Focused } from '../../model/snapshot.js';
import { fileToAttachment, formatBytes, type ImageTools, imageFiles, type PendingAttachment, toTurnAttachment } from './attachments.js';
import { type Composed, expandAlias, parseComposer, slashMenu } from './slash.js';

export type ComposerProps = {
  agent: string;
  /** A turn runs: a message is kept (not sent) with the `busy; /interrupt to cancel` hint; slash commands still run. */
  busy: boolean;
  /** Another client holds the session: the banner shows, the textarea is disabled. */
  readOnly: Focused['readOnly'];
  /** The runtime's slash commands (from `session.show`'s runtime info), offered in the `/` menu after the composer's own. */
  commands?: readonly string[];
  /** Runs `c`; true when the text may clear (false: the send failed, its toast is shown, the text stays). */
  onRun(c: Composed): Promise<boolean>;
  /** Told why an image could not be attached (too large, not an image type). */
  onReject?(message: string): void;
  /** The browser's image decoding, replaceable in tests. */
  imageTools?: ImageTools;
};

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The message box at the bottom of the session: Enter sends (or runs a slash command, see `slash.ts`), Shift-Enter
 * is a newline. The text clears only once the send succeeded (a failure keeps it, editable); Enter does nothing more
 * while one is in flight. It grows with its lines (up to eight). Read-only shows `controlled by <client> since <time>`.
 *
 * Typing `/` opens the command menu above the box (`slashMenu`): ↑/↓ move, Tab or Enter completes the highlighted
 * command into the box as `/name ` (Enter again sends it; Enter on a command typed out in full runs it), a click
 * completes too, Esc closes it for this text. It
 * closes by itself once the text is no longer one `/word`. A pinned skill shows and completes under its short name
 * and is sent under the runtime's full one (`expandAlias`).
 *
 * Images pasted (⌘V / Ctrl-V) or dropped on the box wait as chips above it (thumbnail, name, size, ×) and go with
 * the next message; Enter with only chips sends them without text. A slash command leaves the chips in place.
 * Large images are scaled down first (`attachments.ts`); one still too large is refused through `onReject`.
 */
export function Composer({ agent, busy, readOnly, commands = [], onRun, onReject, imageTools }: ComposerProps) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [dropping, setDropping] = useState(false);
  /** The text the menu was dismissed for (Esc); typing on reopens it. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const hint = useId();
  /** Numbers pasted images (`pasted-1.png`, …) for the life of the composer. */
  const pasted = useRef(0);
  /** The chips' count as of the latest render, for the limit check across the reads of a paste. */
  const count = useRef(0);
  count.current = attachments.length;

  const menu = useMemo(() => (dismissed === text ? null : slashMenu(text, commands)), [text, commands, dismissed]);
  const open = menu !== null && menu.length > 0;
  const chosen = open ? Math.min(pick, menu.length - 1) : 0;

  const update = (value: string): void => {
    setText(value);
    setPick(0);
    setDismissed(null);
  };
  const complete = (name: string): void => update(`${name} `);

  const run = (): void => {
    const parsed = parseComposer(text) ?? (attachments.length > 0 ? { kind: 'send' as const, text: '' } : null);
    if (parsed === null || sending || (parsed.kind === 'send' && busy)) return;
    const images = parsed.kind === 'send' ? attachments : [];
    const c: Composed =
      parsed.kind === 'send'
        ? { kind: 'send', text: expandAlias(parsed.text, commands), ...(images.length > 0 ? { attachments: images.map(toTurnAttachment) } : {}) }
        : parsed;
    const sent = text;
    setSending(true);
    void onRun(c).then(
      (ok) => {
        setSending(false);
        if (!ok) return;
        // Text typed (and images added) meanwhile are the user's next message: keep them.
        setText((t) => (t === sent ? '' : t));
        if (images.length > 0) setAttachments((cur) => cur.filter((a) => !images.includes(a)));
      },
      () => setSending(false),
    );
  };

  const attach = (files: File[]): void => {
    if (files.length === 0 || readOnly !== null) return;
    void (async () => {
      for (const file of files) {
        if (count.current >= MAX_ATTACHMENTS_PER_TURN) {
          onReject?.(`a message may carry at most ${MAX_ATTACHMENTS_PER_TURN} images`);
          return;
        }
        try {
          const a = await fileToAttachment(file, ++pasted.current, imageTools);
          count.current++;
          setAttachments((cur) => (cur.length >= MAX_ATTACHMENTS_PER_TURN ? cur : [...cur, a]));
        } catch (err) {
          onReject?.(errorText(err));
        }
      }
    })();
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = imageFiles(e.clipboardData);
    if (files.length === 0) return; // text pastes go into the box as usual
    e.preventDefault();
    attach(files);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>): void => {
    if (readOnly !== null || ![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    setDropping(true);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    setDropping(false);
    const files = imageFiles(e.dataTransfer);
    if (files.length === 0) return;
    e.preventDefault();
    attach(files);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (open && menu !== null) {
      const entry = menu[chosen];
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          return setPick((chosen + 1) % menu.length);
        case 'ArrowUp':
          e.preventDefault();
          return setPick((chosen - 1 + menu.length) % menu.length);
        case 'Tab':
          e.preventDefault();
          if (entry !== undefined) complete(entry.name);
          return;
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          return setDismissed(text);
        case 'Enter':
          if (e.shiftKey) return;
          e.preventDefault();
          // The command typed out in full runs; a partial one completes first (Enter again runs it).
          if (entry !== undefined && entry.name !== text) return complete(entry.name);
          return run();
        default:
          return;
      }
    }
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    run();
  };

  const rows = Math.min(8, Math.max(1, text.split('\n').length));
  return (
    <div className="composer-wrap" onDragOver={onDragOver} onDragLeave={() => setDropping(false)} onDrop={onDrop}>
      {readOnly !== null && (
        <div className="composer__readonly" role="status" aria-label="Read only">
          controlled by {readOnly.client} since {clockTime(readOnly.since, false)}
        </div>
      )}
      {open && menu !== null && (
        <div className="menu slash-menu" role="listbox" aria-label="Commands">
          {menu.map((entry, i) => (
            <div
              key={entry.name}
              role="option"
              aria-selected={i === chosen}
              data-command={entry.name}
              className={cls('menu-item', i === chosen && 'is-active')}
              onMouseDown={(e) => {
                // Before the textarea's blur, so the focus stays in the box.
                e.preventDefault();
                complete(entry.name);
              }}
            >
              <span className="slash-menu__name">{entry.name}</span>
              {entry.what !== undefined && <span className="menu-item__key">{entry.what}</span>}
            </div>
          ))}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="composer__attachments" role="list" aria-label="Attachments">
          {attachments.map((a) => (
            <span key={a.id} role="listitem" className="attachment" data-attachment={a.name}>
              <img className="attachment__thumb" src={a.url} alt="" />
              <span className="attachment__name" title={a.name}>
                {a.name}
              </span>
              <span className="dim">{formatBytes(a.bytes)}</span>
              <button
                type="button"
                className="attachment__remove"
                aria-label={`Remove ${a.name}`}
                onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className={cls('composer', busy && 'is-busy', dropping && 'is-dropping')}>
        <textarea
          className="composer__input"
          aria-label="Message"
          aria-describedby={hint}
          aria-autocomplete="list"
          aria-expanded={open}
          data-focus="composer"
          rows={rows}
          placeholder={`Message ${agent}… (/ for commands)`}
          disabled={readOnly !== null}
          value={text}
          onChange={(e) => update(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <span id={hint} className="composer__hint dim">
          {busy ? 'busy; /interrupt to cancel' : attachments.length > 0 ? '⏎ send with images · ⇧⏎ newline' : '⏎ send · ⇧⏎ newline'}
        </span>
      </div>
    </div>
  );
}
