import type { InputRequest, InputResponse, QuestionPrompt } from '@ando/protocol';
import { Box, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { useEffect, useState } from 'react';
import { GRUVBOX, makeTheme } from '../theme.js';
import { Text } from '../dim.js';
import { Clickable } from '../tui/mouse/ClickRegistry.js';
import { CardButton } from './PermissionCard.js';

export type QuestionCardProps = {
  request: InputRequest;
  onRespond: (response: InputResponse) => void;
  /** Whether the card owns the keyboard (default true). */
  focused?: boolean;
  /** Called with true while a text sub-mode (deny message, free text) is open: Esc then cancels it, not the view. */
  onEditing?: (editing: boolean) => void;
  color?: boolean;
  /**
   * Clickable buttons (the ui; attach leaves it unset and the card is unchanged): `[ Answer ]` on each option of a
   * single-select question answers with it, a click on a multi-select option toggles it and one `[ Answer ]` sends
   * the toggled set; `[ Other ]` opens the free-text line. A click on an option's text moves the cursor there.
   */
  buttons?: boolean;
};

type Answers = Record<string, string | string[]>;

/**
 * The questions of a request, one at a time: ↑/↓ move the `›` cursor, space toggles an option of a multi-select
 * question, enter confirms, `o` answers with free text instead. After the last one: `{ kind: 'question', answers }`
 * keyed by question text.
 */
export function QuestionCard({ request, onRespond, focused = true, onEditing, color = true, buttons = false }: QuestionCardProps): React.JSX.Element {
  const t = makeTheme(color);
  const prompt = request.prompt as QuestionPrompt;
  const questions = Array.isArray(prompt.questions) ? prompt.questions : [];
  const [index, setIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [toggled, setToggled] = useState<ReadonlySet<number>>(new Set());
  const [mode, setMode] = useState<'options' | 'other'>('options');
  const [other, setOther] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    onEditing?.(mode === 'other');
    return () => onEditing?.(false);
  }, [mode, onEditing]);
  const q = questions[index];

  const confirm = (answer: string | string[]): void => {
    if (q === undefined || answered) return;
    const next = { ...answers, [q.question]: answer };
    if (index + 1 >= questions.length) {
      setAnswered(true);
      onRespond({ kind: 'question', answers: next });
      return;
    }
    setAnswers(next);
    setIndex(index + 1);
    setCursor(0);
    setToggled(new Set());
    setMode('options');
    setOther('');
    setError(null);
  };

  const toggle = (i: number): void => {
    const s = new Set(toggled);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    setToggled(s);
    setError(null);
  };
  /** Enter on a multi-select question: the toggled options, or an error when there are none. */
  const confirmToggled = (): void => {
    if (q === undefined) return;
    const labels = q.options.filter((_o, i) => toggled.has(i)).map((o) => o.label);
    if (labels.length === 0) setError('select at least one');
    else confirm(labels);
  };
  const openOther = (): void => {
    setMode('other');
    setError(null);
  };

  useInput(
    (input, key) => {
      if (q === undefined || answered) return;
      if (mode === 'other') {
        if (key.escape) {
          setMode('options');
          setOther('');
        }
        return;
      }
      const n = q.options.length;
      if (key.upArrow) setCursor((c) => (n === 0 ? 0 : (c - 1 + n) % n));
      else if (key.downArrow) setCursor((c) => (n === 0 ? 0 : (c + 1) % n));
      else if (input === ' ' && q.multiSelect && n > 0) toggle(cursor);
      else if (key.return) {
        if (n === 0) {
          setMode('other');
          return;
        }
        if (!q.multiSelect) {
          confirm((q.options[cursor] ?? q.options[0])?.label ?? '');
          return;
        }
        confirmToggled();
      } else if (!key.ctrl && !key.meta && input.toLowerCase() === 'o') openOther();
    },
    { isActive: focused },
  );

  const submitOther = (text: string): void => {
    const v = text.trim();
    if (v === '') {
      setError('type an answer, or esc to go back');
      return;
    }
    confirm(v);
  };

  if (q === undefined) {
    return (
      <Box borderStyle="round" paddingX={1}>
        <Text>{t.warn(`? question ${request.id} has no questions`)}</Text>
      </Box>
    );
  }
  const progress = questions.length > 1 ? t.dim(` (${index + 1}/${questions.length})`) : '';
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color ? GRUVBOX.aqua : undefined} paddingX={1}>
      <Text>
        {t.warn('? question')}
        {q.header === '' ? '' : ` ${t.dim(`[${q.header}]`)}`} {t.bold(q.question)}
        {q.multiSelect ? t.dim(' (multi-select)') : ''}
        {progress}
      </Text>
      {q.options.map((o, i) => {
        const here = i === cursor && mode === 'options';
        const box = q.multiSelect ? `${toggled.has(i) ? '[x]' : '[ ]'} ` : '';
        const label = here ? t.key(`${box}${o.label}`) : `${box}${o.label}`;
        const line = (
          <Text key={i}>
            {here ? t.key('› ') : '  '}
            {label}
            {o.description === '' ? '' : t.dim(` — ${o.description}`)}
          </Text>
        );
        if (!buttons) return line;
        const live = !answered && mode === 'options';
        return (
          <Box key={i}>
            <Clickable
              id={`card:${request.id}:${index}:opt:${i}`}
              onClick={() => {
                if (!live) return;
                setCursor(i);
                if (q.multiSelect) toggle(i);
              }}
            >
              {line}
            </Clickable>
            {q.multiSelect ? null : (
              <>
                <Text> </Text>
                <CardButton
                  id={`card:${request.id}:${index}:answer:${i}`}
                  label="Answer"
                  primary={here}
                  focused={false}
                  color={color}
                  onPress={() => (live ? confirm(o.label) : undefined)}
                />
              </>
            )}
          </Box>
        );
      })}
      {buttons && !answered && mode === 'options' ? (
        <Box gap={1}>
          {q.multiSelect && q.options.length > 0 ? (
            <CardButton id={`card:${request.id}:${index}:answer`} label="Answer" primary focused={false} color={color} onPress={confirmToggled} />
          ) : null}
          <CardButton id={`card:${request.id}:${index}:other`} label="Other" primary={false} focused={false} color={color} onPress={openOther} />
        </Box>
      ) : null}
      {mode === 'other' ? (
        <Box>
          <Text>{t.dim('other (enter sends, esc goes back): ')}</Text>
          <Text>
            <TextInput value={other} onChange={setOther} onSubmit={submitOther} focus={focused} showCursor={focused} />
          </Text>
        </Box>
      ) : null}
      {error === null ? null : <Text>{t.err(error)}</Text>}
      {answered ? (
        <Text>{t.dim('sending…')}</Text>
      ) : mode === 'options' ? (
        <Text>
          {t.dim(`↑/↓ move${q.multiSelect ? ' · space toggle' : ''} · enter confirm · o other`)}
          {t.dim(focused ? '   Tab: composer' : '   (Tab to answer)')}
        </Text>
      ) : null}
    </Box>
  );
}
