import { stripVTControlCharacters } from 'node:util';
import { type AndoEvent, type EventType, EventTypeSchema } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { EventText, isTerminal } from '../src/ui/follow.js';
import { renderEvent } from '../src/ui/render-event.js';
import { GRUVBOX } from '../src/ui/theme.js';

/** The truecolor SGR for `hex`, e.g. `38;2;R;G;Bm`. */
const fg = (hex: string): string => `38;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(';')}m`;

let seq = 0;
const ev = (type: EventType, payload: Record<string, unknown> = {}, turn_id: string | null = 'trn_1'): AndoEvent => ({
  schema_version: 1,
  id: `evt_${++seq}`,
  seq,
  session_id: 'ses_1',
  turn_id,
  ts: '2026-11-07T10:00:00.000Z',
  type,
  payload,
});

const plain = { color: false, width: 100 };
const colored = { color: true, width: 100 };
const hasAnsi = (s: string): boolean => stripVTControlCharacters(s) !== s;

describe('renderEvent', () => {
  it('tool.started renders the tool name and a one-line input summary', () => {
    expect(renderEvent(ev('tool.started', { tool_name: 'Bash', input: { command: 'ls -la' } }), plain)).toBe('⚙ Bash  ls -la');
    expect(renderEvent(ev('tool.started', { tool_name: 'Read', input: { file_path: '/tmp/a.md' } }), plain)).toBe('⚙ Read  /tmp/a.md');
    expect(renderEvent(ev('tool.started', { tool_name: 'Grep', input: { pattern: 'x', n: 1 } }), plain)).toBe('⚙ Grep  {"pattern":"x","n":1}');
  });

  it('truncates the tool summary to the width with an ellipsis', () => {
    const line = renderEvent(ev('tool.started', { tool_name: 'Bash', input: { command: 'x'.repeat(200) } }), { color: false, width: 60 });
    expect(line).not.toBeNull();
    expect((line ?? '').length).toBeLessThanOrEqual(60);
    expect(line).toMatch(/…$/);
    const multi = renderEvent(ev('tool.started', { tool_name: 'Bash', input: { command: 'echo a\necho b' } }), plain);
    expect(multi).toBe('⚙ Bash  echo a echo b');
  });

  it('message.delta returns the text verbatim; skip mode hides it', () => {
    expect(renderEvent(ev('message.delta', { text: 'hel' }), plain)).toBe('hel');
    expect(renderEvent(ev('message.delta', { text: 'lo\n  world' }), colored)).toBe('lo\n  world');
    expect(renderEvent(ev('message.delta', { text: 'x' }), { ...plain, deltas: 'skip' })).toBeNull();
  });

  it('message.completed is null when streaming deltas, the full text when skipping them', () => {
    expect(renderEvent(ev('message.completed', { text: 'hi' }), plain)).toBeNull();
    expect(renderEvent(ev('message.completed', { text: '' }), plain)).toBe('');
    expect(renderEvent(ev('message.completed', { text: 'hi there' }), { ...plain, deltas: 'skip' })).toBe('hi there');
  });

  it('input.requested permission renders a yellow line with the request id and the respond hint', () => {
    const e = ev('input.requested', { request_id: 'req_abc', kind: 'permission', native_ref: 'n', prompt: { tool_name: 'Bash', input: {}, suggestions: [] } });
    const c = renderEvent(e, colored) ?? '';
    expect(c).toContain(`\u001b[${fg(GRUVBOX.yellow)}`);
    const p = renderEvent(e, plain);
    expect(p).toBe('? permission Bash — request req_abc  (ando approval respond req_abc --allow|--deny)');
  });

  it('input.requested question points at input respond', () => {
    const e = ev('input.requested', { request_id: 'req_q', kind: 'question', native_ref: 'n', prompt: { questions: [] } });
    expect(renderEvent(e, plain)).toBe('? question — request req_q  (ando input respond req_q --text …)');
  });

  it('input.resolved / invalidated', () => {
    expect(renderEvent(ev('input.resolved', { request_id: 'req_1', kind: 'permission', resolved_by: 'cli' }), plain)).toBe('✔ input req_1 resolved by cli');
    expect(renderEvent(ev('input.invalidated', { request_id: 'req_1', reason: 'turn_ended' }), plain)).toBe('✖ input req_1 invalidated (turn_ended)');
  });

  it('turn lines', () => {
    expect(renderEvent(ev('turn.started', { text: 'do it' }), plain)).toBe('▶ turn started\n    do it');
    expect(renderEvent(ev('turn.started', { text: 'look', attachments: [{ name: 'a.png' }, { name: 'b.png' }] }), plain)).toBe('▶ turn started · 2 images\n    look');
    expect(renderEvent(ev('turn.completed', { status: 'success', usage: null, cost_usd: 0.0123, error: null, duration_ms: 1500 }), plain)).toBe(
      '■ turn success (1.5s, $0.0123)',
    );
    expect(renderEvent(ev('turn.completed', { status: 'error', usage: null, cost_usd: null, error: 'boom', duration_ms: 20 }), plain)).toBe(
      '■ turn error (20ms)\n  boom',
    );
    const ok = renderEvent(ev('turn.completed', { status: 'success', duration_ms: 5 }), colored) ?? '';
    expect(ok).toContain(`\u001b[${fg(GRUVBOX.green)}`);
    expect(renderEvent(ev('turn.interrupted', { status: 'interrupted' }), plain)).toBe('■ turn interrupted');
  });

  it('session, runtime and controller lines', () => {
    expect(renderEvent(ev('session.stopped', { reason: 'user' }, null), plain)).toBe('● session stopped (user)');
    expect(renderEvent(ev('session.failed', { code: 'E_RUNTIME', reason: 'crash' }, null), plain)).toBe('● session failed (crash)');
    expect(renderEvent(ev('session.recovery_required', { reason: 'restart' }, null), plain)).toBe('● session recovery required (restart)');
    expect(renderEvent(ev('runtime.initialized', { model: 'claude-sonnet-5-5' }, null), plain)).toBe('● runtime ready · model claude-sonnet-5-5');
    expect(
      renderEvent(
        ev(
          'runtime.initialized',
          { model: 'claude-sonnet-5-5', tools: ['Bash', 'Read', 'Edit'], skills: ['a'], plugins: [], inherited_settings: true },
          null,
        ),
        plain,
      ),
    ).toBe('● runtime ready · model claude-sonnet-5-5 · 3 tools · 1 skill · 0 plugins · inherited user settings');
    expect(renderEvent(ev('runtime.initialized', { tools: [], inherited_settings: false }, null), plain)).toBe(
      '● runtime ready · model unknown · 0 tools',
    );
    expect(renderEvent(ev('controller.acquired', { lease_id: 'ctl_1', client: 'cli' }, null), plain)).toBe('● controller acquired by cli');
  });

  it('progress.updated renders its note as a dim line; other progress and auth.status are hidden', () => {
    expect(renderEvent(ev('progress.updated', { note: 'inherit_user_settings: loading ~/.claude\nuser settings' }, null), plain)).toBe(
      '· inherit_user_settings: loading ~/.claude user settings',
    );
    expect(hasAnsi(renderEvent(ev('progress.updated', { note: 'x' }, null), colored) ?? '')).toBe(true);
    expect(renderEvent(ev('progress.updated', { n: 1 }), plain)).toBeNull();
    expect(renderEvent(ev('progress.updated', { note: '  ' }), plain)).toBeNull();
    expect(renderEvent(ev('progress.updated', { debug: true }), plain)).toBeNull();
    expect(renderEvent(ev('auth.status', {}), plain)).toBeNull();
  });

  it('emits zero ANSI for every event type when color is off', () => {
    const payloads: Record<EventType, Record<string, unknown>> = {
      'session.created': { agent_name: 'a', agent_version: 1, workspace: '/w', model: 'm', harness: 'fake' },
      'session.resumed': { resume_id: 'r' },
      'session.stopped': { reason: 'user' },
      'session.failed': { code: 'E_RUNTIME', reason: 'crash' },
      'session.recovery_required': { code: 'E_RECOVERY', reason: 'restart' },
      'session.completed': {},
      'session.reopened': {},
      'runtime.initialized': { runtime_session_id: 'x', model: 'm', tools: [], skills: [], mcp_servers: [], inherited_settings: false },
      'auth.status': { ok: true },
      'turn.started': { text: 'go' },
      'turn.completed': { status: 'error', usage: null, cost_usd: 0.5, error: 'e', duration_ms: 1200 },
      'turn.interrupted': { status: 'interrupted' },
      'message.delta': { text: 'hi' },
      'message.completed': { text: 'hi' },
      'tool.started': { tool_name: 'Bash', input: { command: 'ls' } },
      'tool.completed': { tool_name: 'Bash', is_error: true },
      'progress.updated': { n: 1 },
      'input.requested': { request_id: 'r', kind: 'permission', native_ref: 'n', prompt: { tool_name: 'Bash', input: {}, suggestions: [] } },
      'input.resolved': { request_id: 'r', kind: 'permission', resolved_by: 'cli' },
      'input.invalidated': { request_id: 'r', reason: 'turn_ended' },
      'controller.acquired': { lease_id: 'l', client: 'cli' },
      'controller.released': { lease_id: 'l', client: 'cli' },
    };
    for (const type of EventTypeSchema.options) {
      for (const deltas of ['stream', 'skip'] as const) {
        const out = renderEvent(ev(type, payloads[type]), { ...plain, deltas }) ?? '';
        expect(out.includes('\u001b'), type).toBe(false);
      }
    }
    for (const kind of ['question', 'auth']) {
      expect((renderEvent(ev('input.requested', { request_id: 'r', kind, prompt: { message: 'm' } }), plain) ?? '').includes('\u001b')).toBe(false);
    }
  });
});

describe('EventText', () => {
  it('streams deltas on one line and closes it before the next event', () => {
    const t = new EventText(plain);
    const out = [
      ev('turn.started', { text: 'go' }),
      ev('message.delta', { text: 'h' }),
      ev('message.delta', { text: 'i' }),
      ev('message.completed', { text: 'hi' }),
      ev('turn.completed', { status: 'success', duration_ms: 3 }),
    ]
      .map((e) => t.next(e))
      .join('');
    expect(out).toBe('▶ turn started\n    go\nhi\n■ turn success (3ms)\n');
  });

  it('prints completed text that was not streamed as deltas', () => {
    const t = new EventText(plain);
    expect(t.next(ev('message.delta', { text: 'done' })) + t.next(ev('message.completed', { text: 'done[denied]' }))).toBe('done[denied]\n');
    expect(t.next(ev('message.completed', { text: 'whole' }))).toBe('whole\n');
  });
});

describe('isTerminal', () => {
  it('ends on our turn (at any seq) and on a session end after the baseline', () => {
    const stop = { afterSeq: 5, turnId: 'trn_1' };
    expect(isTerminal({ ...ev('turn.completed', {}), seq: 4 }, stop)).toBe('turn_completed');
    expect(isTerminal({ ...ev('session.stopped', {}, null), seq: 4 }, stop)).toBeNull();
    expect(isTerminal({ ...ev('turn.completed', {}, 'trn_other'), seq: 9 }, stop)).toBeNull();
    expect(isTerminal({ ...ev('turn.completed', {}), seq: 9 }, stop)).toBe('turn_completed');
    expect(isTerminal({ ...ev('turn.interrupted', {}), seq: 9 }, stop)).toBe('turn_interrupted');
    expect(isTerminal({ ...ev('session.stopped', {}, null), seq: 9 }, stop)).toBe('session_ended');
    expect(isTerminal({ ...ev('message.delta', {}), seq: 9 }, stop)).toBeNull();
  });

  it('without a turn id, any turn end after the baseline ends it', () => {
    const stop = { afterSeq: 5 };
    expect(isTerminal({ ...ev('turn.completed', {}, 'trn_old'), seq: 3 }, stop)).toBeNull();
    expect(isTerminal({ ...ev('turn.completed', {}, 'trn_new'), seq: 6 }, stop)).toBe('turn_completed');
  });
});
