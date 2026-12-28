import { AndoError, type QuestionPrompt } from '@ando/protocol';

export type FakeStep =
  | { kind: 'delta'; text: string }
  | { kind: 'tool'; name: string; input: Record<string, unknown>; is_error?: boolean }
  | { kind: 'permission'; tool_name: string; input: Record<string, unknown> }
  | { kind: 'question'; prompt: QuestionPrompt }
  | { kind: 'wait_ms'; ms: number }
  | { kind: 'fail'; error: string }
  | { kind: 'exit'; code: number };

const bad = (segment: string): AndoError => new AndoError('E_VALIDATION', `Malformed fake script segment: ${segment}`, { segment });

function json(segment: string, raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw bad(segment);
  }
}

function jsonObject(segment: string, raw: string): Record<string, unknown> {
  const v = json(segment, raw);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw bad(segment);
  return v as Record<string, unknown>;
}

function parseSegment(segment: string): FakeStep {
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(segment);
  if (m === null) throw bad(segment);
  const kind = m[1] as string;
  const rest = m[2] ?? '';
  switch (kind) {
    case 'delta':
      return { kind, text: rest };
    case 'tool':
    case 'permission': {
      const sp = rest.search(/\s/);
      if (sp <= 0) throw bad(segment);
      const name = rest.slice(0, sp);
      const input = jsonObject(segment, rest.slice(sp).trim());
      return kind === 'tool' ? { kind, name, input } : { kind, tool_name: name, input };
    }
    case 'question': {
      const prompt = jsonObject(segment, rest);
      if (!Array.isArray(prompt.questions)) throw bad(segment);
      return { kind, prompt: prompt as QuestionPrompt };
    }
    case 'wait_ms':
    case 'exit': {
      if (!/^\d+$/.test(rest)) throw bad(segment);
      return kind === 'wait_ms' ? { kind, ms: Number(rest) } : { kind, code: Number(rest) };
    }
    case 'fail':
      if (rest === '') throw bad(segment);
      return { kind, error: rest };
    default:
      throw bad(segment);
  }
}

/** `fake: delta hi | permission Bash {"command":"ls"}` -> steps. Any other text is a single echoing delta. */
export function parseScript(text: string): FakeStep[] {
  if (!text.startsWith('fake:')) return [{ kind: 'delta', text }];
  return text
    .slice('fake:'.length)
    .split('|')
    .map((s) => s.trim())
    .map(parseSegment);
}
