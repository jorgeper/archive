import type { InputRequest, InputResponse, PermissionPrompt } from '@ando/protocol';
import { Box, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { useEffect, useState } from 'react';
import { GRUVBOX, makeTheme } from '../theme.js';
import { Text } from '../dim.js';
import { Clickable } from '../tui/mouse/ClickRegistry.js';
import { ACCENT, ON_ACCENT } from '../tui/theme.js';

export type PermissionCardProps = {
  request: InputRequest;
  onRespond: (response: InputResponse) => void;
  /** Whether the card owns the keyboard (default true). */
  focused?: boolean;
  /** Called with true while a text sub-mode (deny message, free text) is open: Esc then cancels it, not the view. */
  onEditing?: (editing: boolean) => void;
  color?: boolean;
  /**
   * Clickable buttons above the keys (the ui; attach leaves it unset and the card is unchanged). ←/→ move the `›`
   * between them and Enter presses the one it is on; nothing is under it until an arrow puts it there.
   */
  buttons?: boolean;
};

const MAX_INPUT_LINES = 20;

/** The buttons, in order: the response each gives (`message` opens the deny-with-message line). */
const BUTTONS = [
  { label: 'Allow', response: { kind: 'permission', behavior: 'allow', remember: false } },
  { label: 'Allow always', response: { kind: 'permission', behavior: 'allow', remember: true } },
  { label: 'Deny', response: { kind: 'permission', behavior: 'deny', remember: false } },
  { label: 'Deny with message', response: 'message' },
] as const satisfies ReadonlyArray<{ label: string; response: InputResponse | 'message' }>;

/**
 * A card button: a cell for the `›` focus marker, then `[ label ]`. With colour the primary one sits on the accent
 * fill and the others are plain; without colour it is the text alone.
 */
export function CardButton({ id, label, primary, focused, color, onPress }: { id: string; label: string; primary: boolean; focused: boolean; color: boolean; onPress: () => void }) {
  const fill = color && primary ? { backgroundColor: ACCENT, color: ON_ACCENT, bold: true } : color && focused ? { bold: true } : {};
  return (
    <Clickable id={id} flexShrink={0} onClick={onPress}>
      <Text>
        {focused ? '›' : ' '}
        <Text {...fill} {...(color && focused ? { underline: true } : {})}>{`[ ${label} ]`}</Text>
      </Text>
    </Clickable>
  );
}

/** `input` as 2-space JSON, cut to at most 20 lines (the last one saying how many were left out). */
export function prettyInput(input: unknown): string[] {
  const lines = (JSON.stringify(input ?? {}, null, 2) ?? '{}').split('\n');
  if (lines.length <= MAX_INPUT_LINES) return lines;
  const kept = lines.slice(0, MAX_INPUT_LINES - 1);
  return [...kept, `… ${lines.length - kept.length} more lines`];
}

/** A tool permission request answered by one key: allow, deny, allow and remember, or deny with a message. */
export function PermissionCard({ request, onRespond, focused = true, onEditing, color = true, buttons = false }: PermissionCardProps): React.JSX.Element {
  const t = makeTheme(color);
  const prompt = request.prompt as PermissionPrompt;
  const [mode, setMode] = useState<'keys' | 'message'>('keys');
  const [message, setMessage] = useState('');
  const [answered, setAnswered] = useState(false);
  const [button, setButton] = useState<number | null>(null);

  useEffect(() => {
    onEditing?.(mode === 'message');
    return () => onEditing?.(false);
  }, [mode, onEditing]);

  const answer = (response: InputResponse): void => {
    if (answered) return;
    setAnswered(true);
    onRespond(response);
  };
  /** A button, by click or Enter: exactly what its key does. */
  const press = (i: number): void => {
    const b = BUTTONS[i];
    if (b === undefined || answered || mode !== 'keys') return;
    if (b.response === 'message') setMode('message');
    else answer(b.response);
  };

  useInput(
    (input, key) => {
      if (answered) return;
      if (mode === 'message') {
        if (key.escape) {
          setMode('keys');
          setMessage('');
        }
        return;
      }
      if (key.ctrl || key.meta) return;
      if (buttons && (key.leftArrow || key.rightArrow)) {
        const step = key.leftArrow ? -1 : 1;
        setButton((b) => (b === null ? (step < 0 ? BUTTONS.length - 1 : 0) : Math.max(0, Math.min(BUTTONS.length - 1, b + step))));
        return;
      }
      if (buttons && key.return) {
        if (button !== null) press(button);
        return;
      }
      switch (input.toLowerCase()) {
        case 'a':
          answer({ kind: 'permission', behavior: 'allow', remember: false });
          break;
        case 'd':
          answer({ kind: 'permission', behavior: 'deny', remember: false });
          break;
        case 'r':
          answer({ kind: 'permission', behavior: 'allow', remember: true });
          break;
        case 'm':
          setMode('message');
          break;
        default:
          break;
      }
    },
    { isActive: focused },
  );

  const submitMessage = (text: string): void => {
    const m = text.trim();
    answer(m === '' ? { kind: 'permission', behavior: 'deny', remember: false } : { kind: 'permission', behavior: 'deny', remember: false, message: m });
  };

  const keys = (
    <Text>
      {t.key('[a]')}
      {'llow  '}
      {t.key('[d]')}
      {'eny  '}
      {t.key('[r]')}
      {' allow+remember  '}
      {t.key('[m]')}
      {' deny with message'}
      {t.dim(focused ? '   Tab: composer' : '   (Tab to answer)')}
    </Text>
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color ? GRUVBOX.yellow : undefined} paddingX={1}>
      <Text>
        {t.warn('? permission')} {t.bold(prompt.tool_name)} {t.dim(`· request ${request.id}`)}
      </Text>
      {prompt.description !== undefined && prompt.description !== '' ? <Text>{prompt.description}</Text> : null}
      {prettyInput(prompt.input).map((line, i) => (
        <Text key={i}>{line}</Text>
      ))}
      {answered ? (
        <Text>{t.dim('sending…')}</Text>
      ) : mode === 'message' ? (
        <Box>
          <Text>{t.dim('deny with message (enter sends, esc cancels): ')}</Text>
          <Text>
            <TextInput value={message} onChange={setMessage} onSubmit={submitMessage} focus={focused} showCursor={focused} />
          </Text>
        </Box>
      ) : buttons ? (
        <Box flexDirection="column">
          <Box gap={1}>
            {BUTTONS.map((b, i) => (
              <CardButton key={b.label} id={`card:${request.id}:${i}`} label={b.label} primary={i === 0} focused={focused && button === i} color={color} onPress={() => press(i)} />
            ))}
          </Box>
          {keys}
        </Box>
      ) : (
        keys
      )}
    </Box>
  );
}
