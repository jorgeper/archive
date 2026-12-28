import type { AndoEvent, EventType } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { editStats, eventLine, toolSummary } from '../src/model/event-line.js';
import { formatCost } from '../src/model/format.js';

let seq = 0;
const ev = (type: EventType, payload: Record<string, unknown> = {}): AndoEvent => ({
  schema_version: 1,
  id: `evt_${++seq}`,
  seq,
  session_id: 'ses_1',
  turn_id: 'trn_1',
  ts: '2026-11-08T10:00:00.000Z',
  type,
  payload,
});

describe('eventLine', () => {
  it('turn.started with attachments lists them on the you line', () => {
    const records = [{ kind: 'image', name: 'shot.png', media_type: 'image/png', bytes: 1200, path: 'attachments/trn_1-1.png' }];
    expect(eventLine(ev('turn.started', { text: 'look', attachments: records }))).toEqual({
      kind: 'you',
      icon: '›',
      text: 'look',
      tone: 'text',
      attachments: [{ name: 'shot.png', bytes: 1200 }],
    });
    expect(eventLine(ev('turn.started', { text: 'look' }))).not.toHaveProperty('attachments');
  });

  it('turn.started is a you line with the text', () => {
    expect(eventLine(ev('turn.started', { text: 'index the brain' }))).toMatchObject({ kind: 'you', text: 'index the brain', tone: 'text' });
  });

  it('tool.started Bash shows ⚙ Bash with the command as detail', () => {
    expect(eventLine(ev('tool.started', { tool_name: 'Bash', input: { command: 'git push origin main' } }))).toEqual({
      kind: 'tool',
      icon: '⚙',
      text: 'Bash',
      detail: 'git push origin main',
      tone: 'muted',
    });
    expect(toolSummary({ file_path: 'src/a.ts' })).toBe('src/a.ts');
    expect(toolSummary({ pattern: 'x' })).toBe('{"pattern":"x"}');
    expect(toolSummary({})).toBe('');
  });

  it('tool.started Edit is an edit line with +n −m', () => {
    const line = eventLine(ev('tool.started', { tool_name: 'Edit', input: { file_path: 'keys.ts', old_string: 'a\nb\nc', new_string: 'a\nb\nc\nd\ne' } }));
    expect(line).toMatchObject({ kind: 'edit', text: 'Edit keys.ts', detail: '+5 −3' });
    expect(editStats('Write', { content: 'one\ntwo\n' })).toEqual({ added: 2, removed: 0 });
    expect(editStats('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b\nc' }, { old_string: 'd\ne', new_string: '' }] })).toEqual({ added: 2, removed: 3 });
    expect(editStats('Bash', { command: 'ls' })).toBeNull();
  });

  it('message.delta streams in stream mode and hides in skip mode; message.completed does the reverse', () => {
    const delta = ev('message.delta', { text: 'hel' });
    const done = ev('message.completed', { text: 'hello\nworld' });
    expect(eventLine(delta)).toMatchObject({ kind: 'agent', text: 'hel', tone: 'text' });
    expect(eventLine(delta, { deltas: 'skip' })).toBeNull();
    expect(eventLine(done)).toBeNull();
    expect(eventLine(done, { deltas: 'skip' })).toMatchObject({ kind: 'agent', text: 'hello\nworld' });
  });

  it('turn.completed success shows ■ turn success · 41s · $0.18; error shows ✗ turn failed · <error> in failed tone', () => {
    expect(eventLine(ev('turn.completed', { status: 'success', duration_ms: 41_000, cost_usd: 0.18 }))).toMatchObject({
      kind: 'turn',
      icon: '■',
      text: 'turn success',
      detail: '41s · $0.18',
    });
    expect(eventLine(ev('turn.completed', { status: 'error', error: 'rate limited,\n retrying' }))).toEqual({
      kind: 'turn',
      icon: '✗',
      text: 'turn failed',
      detail: 'rate limited, retrying',
      tone: 'failed',
    });
  });

  it('input.requested permission shows ? permission Bash … in waiting tone', () => {
    const line = eventLine(ev('input.requested', { request_id: 'inp_1', kind: 'permission', prompt: { tool_name: 'Bash', input: { command: 'ls -la' } } }));
    expect(line).toEqual({ kind: 'input', icon: '?', text: 'permission Bash', detail: 'ls -la', tone: 'waiting' });
    const q = eventLine(ev('input.requested', { kind: 'question', prompt: { questions: [{ question: 'Which branch?', header: '', multiSelect: false, options: [] }] } }));
    expect(q).toMatchObject({ text: 'question', detail: 'Which branch?', tone: 'waiting' });
  });

  it('formatCost shows two decimals everywhere; a nonzero cost under half a cent is <$0.01', () => {
    expect(formatCost(0)).toBe('$0.00');
    expect(formatCost(0.004)).toBe('<$0.01');
    expect(formatCost(0.006)).toBe('$0.01');
    expect(formatCost(0.18)).toBe('$0.18');
    expect(formatCost(12.4)).toBe('$12.40');
    expect(eventLine(ev('turn.completed', { status: 'success', duration_ms: 500, cost_usd: 0.001 }))?.detail).toBe('500ms · <$0.01');
  });

  it('progress.updated note shows a dim note; without note returns null', () => {
    expect(eventLine(ev('progress.updated', { note: 'context  nearly full' }))).toMatchObject({ kind: 'note', text: 'context nearly full', tone: 'dim' });
    expect(eventLine(ev('progress.updated', { debug: 1 }))).toBeNull();
  });
});
