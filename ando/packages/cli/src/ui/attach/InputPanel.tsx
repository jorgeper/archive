import type { AuthPrompt, InputRequest, InputResponse } from '@ando/protocol';
import { Box } from 'ink';
import { makeTheme } from '../theme.js';
import { PermissionCard } from './PermissionCard.js';
import { QuestionCard } from './QuestionCard.js';
import { Text } from '../dim.js';

export type InputPanelProps = {
  /** The pending requests, oldest first; only the first is shown. */
  pending: readonly InputRequest[];
  onRespond: (request: InputRequest, response: InputResponse) => void;
  focused: boolean;
  onEditing?: (editing: boolean) => void;
  color?: boolean;
  /** Clickable buttons on the cards (the ui); unset, the cards are as in attach. */
  buttons?: boolean;
};

/** The card for the oldest pending request (keyed by its id so a new request starts fresh), or nothing. */
export function InputPanel({ pending, onRespond, focused, onEditing, color = true, buttons = false }: InputPanelProps): React.JSX.Element | null {
  const t = makeTheme(color);
  const request = pending[0];
  if (request === undefined) return null;
  const respond = (response: InputResponse): void => onRespond(request, response);
  const more = pending.length > 1 ? <Text>{t.dim(`+${pending.length - 1} more pending after this one`)}</Text> : null;
  let card: React.JSX.Element;
  if (request.kind === 'permission') {
    card = <PermissionCard key={request.id} request={request} onRespond={respond} focused={focused} {...(onEditing === undefined ? {} : { onEditing })} color={color} buttons={buttons} />;
  } else if (request.kind === 'question') {
    card = <QuestionCard key={request.id} request={request} onRespond={respond} focused={focused} {...(onEditing === undefined ? {} : { onEditing })} color={color} buttons={buttons} />;
  } else {
    const a = request.prompt as AuthPrompt;
    card = (
      <Box key={request.id} flexDirection="column" borderStyle="round" paddingX={1}>
        <Text>{t.warn(`? auth required · request ${request.id}`)}</Text>
        {a.message === '' ? null : <Text>{a.message}</Text>}
        {a.instructions === '' ? null : <Text>{t.dim(a.instructions)}</Text>}
        <Text>{t.dim('sign in outside ando, then check: ando auth status')}</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      {card}
      {more}
    </Box>
  );
}
