// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AndoEvent } from '@ando/protocol';
import { clockTime } from '../src/model/format.js';
import { loadSettings, saveSettings } from '../src/settings.js';
import { Log } from '../src/tabs/sessions/Log.js';
import { sessionEvent } from './helpers/fixtures.js';

const at = (s: number): string => new Date(Date.parse('2026-11-08T16:20:00.000Z') + s * 1000).toISOString();
const ev = (type: AndoEvent['type'], payload: Record<string, unknown>, s = 0): AndoEvent => sessionEvent(type, payload, { ts: at(s) });

const lines = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.log__line')];
const agentParagraphs = (): string[] => [...document.querySelectorAll('.log__agent')].map((p) => p.textContent ?? '');
const lineWith = (text: string): HTMLElement => {
  const l = lines().find((x) => x.textContent?.includes(text));
  if (l === undefined) throw new Error(`no log line with ${text}`);
  return l;
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Log', () => {
  it('a you line shows one chip per image sent with the text', () => {
    const records = [
      { kind: 'image', name: 'shot.png', media_type: 'image/png', bytes: 1_300_000, path: 'attachments/trn_1-1.png' },
      { kind: 'image', name: 'two.jpg', media_type: 'image/jpeg', bytes: 48_000, path: 'attachments/trn_1-2.jpg' },
    ];
    render(<Log events={[ev('turn.started', { text: 'what is this?', attachments: records })]} />);
    const you = lineWith('what is this?');
    expect([...you.querySelectorAll('.log__attachment')].map((c) => c.textContent)).toEqual(['🖼 shot.png · 1.2 MB', '🖼 two.jpg · 47 KB']);
  });

  it('groups consecutive deltas into one agent paragraph and replaces it on message.completed', () => {
    const base = [
      ev('turn.started', { text: 'index the second brain' }, 0),
      ev('message.delta', { text: "I'll rebuild " }, 1),
      ev('message.delta', { text: 'the index' }, 2),
      // Hidden progress between deltas does not break the run.
      ev('progress.updated', { tool_use_id: 'toolu_x', elapsed_time_seconds: 1 }, 2),
      ev('message.delta', { text: ' now.' }, 3),
    ];
    const { rerender } = render(<Log events={base} />);
    expect(agentParagraphs()).toEqual(["I'll rebuild the index now."]);
    // You line: `you` in the accent, then the text; every line starts with its dim time.
    const you = lineWith('index the second brain');
    expect(you.querySelector('.log__you')!.textContent).toBe('you');
    expect(you.querySelector('.log__you')!.className).toContain('accent');
    const time = you.querySelector('.log__time')!;
    expect(time.textContent).toBe(clockTime(at(0)));
    expect(time.className).toContain('dim');
    expect(lines()).toHaveLength(2);

    // message.completed replaces the streamed paragraph (it does not add one).
    const completed = [...base, ev('message.completed', { text: "I'll rebuild the index in four sections." }, 4)];
    rerender(<Log events={completed} />);
    expect(agentParagraphs()).toEqual(["I'll rebuild the index in four sections."]);
    expect(lines()).toHaveLength(2);

    // A delta after another line starts a new paragraph; a completed message without deltas adds its own.
    rerender(
      <Log
        events={[
          ...completed,
          ev('tool.started', { tool_name: 'Read', tool_use_id: 'toolu_r', input: { file_path: 'brain/index.md' } }, 5),
          ev('message.delta', { text: 'The index ' }, 6),
          ev('message.delta', { text: 'is rebuilt.' }, 7),
          ev('turn.completed', { status: 'success', duration_ms: 41_000, cost_usd: 0.31 }, 8),
          ev('message.completed', { text: 'A second message.' }, 9),
        ]}
      />,
    );
    expect(agentParagraphs()).toEqual(["I'll rebuild the index in four sections.", 'The index is rebuilt.', 'A second message.']);
    expect(lineWith('turn success').textContent).toContain('41s · $0.31');
  });

  it('a message whose deltas resume after another line shows once: message.completed drops the earlier partial paragraphs of the turn', () => {
    const earlier = [
      ev('turn.started', { text: 'first' }, 0),
      ev('message.delta', { text: 'Done before.' }, 1),
      ev('message.completed', { text: 'Done before.' }, 2),
      ev('turn.completed', { status: 'success' }, 3),
    ];
    const resumed = [
      ...earlier,
      ev('turn.started', { text: 'second' }, 4),
      ev('message.delta', { text: 'First part. ' }, 5),
      ev('tool.started', { tool_name: 'Read', input: { file_path: 'a.md' } }, 6),
      ev('tool.completed', { is_error: false }, 7),
      ev('message.delta', { text: 'Second part.' }, 8),
    ];
    const { rerender } = render(<Log events={resumed} />);
    // Streaming: the two partial paragraphs on either side of the tool line.
    expect(agentParagraphs()).toEqual(['Done before.', 'First part. ', 'Second part.']);
    rerender(<Log events={[...resumed, ev('message.completed', { text: 'First part. Second part.' }, 9)]} />);
    // Completed: the whole text once, after the tool line; the earlier turn's message is untouched.
    expect(agentParagraphs()).toEqual(['Done before.', 'First part. Second part.']);
    expect(lines().map((l) => l.querySelector('.log__you, .log__agent, .log__text')?.textContent)).toEqual([
      'you',
      'Done before.',
      '■ turn success',
      'you',
      '⚙ Read',
      'First part. Second part.',
    ]);
  });

  it('appends the tool result summary dim to its tool line by tool_use_id and marks is_error in the failed tone', () => {
    render(
      <Log
        events={[
          ev('tool.started', { tool_name: 'Glob', tool_use_id: 'toolu_1', input: { pattern: '**/*.md' } }, 0),
          ev('tool.started', { tool_name: 'Bash', tool_use_id: 'toolu_2', input: { command: 'git push origin main' } }, 1),
          // Out of order: the results find their own lines.
          ev('tool.completed', { tool_use_id: 'toolu_2', is_error: true, summary: 'Permission denied\nmore' }, 2),
          ev('tool.completed', { tool_use_id: 'toolu_1', is_error: false, summary: '412 files\n/a.md\n/b.md' }, 3),
          ev('tool.started', { tool_name: 'Edit', tool_use_id: 'toolu_3', input: { file_path: 'brain/index.md', old_string: 'a\nb', new_string: 'a\nb\nc' } }, 4),
          // No tool_use_id (the fake runtime): the latest tool line without a result takes it.
          ev('tool.completed', { is_error: false }, 5),
        ]}
      />,
    );
    expect(lines()).toHaveLength(3);
    const glob = lineWith('⚙ Glob');
    expect(glob.querySelector('.log__text')!.textContent).toBe('⚙ Glob');
    expect(glob.querySelector('.log__detail')!.textContent).toBe(' {"pattern":"**/*.md"}');
    const globResult = glob.querySelector('.log__result')!;
    expect(globResult.textContent).toBe(' 412 files');
    expect(globResult.className).toContain('dim');

    const bash = lineWith('⚙ Bash');
    expect(bash.querySelector('.log__detail')!.textContent).toBe(' git push origin main');
    const bashResult = bash.querySelector('.log__result')!;
    expect(bashResult.textContent).toBe(' Permission denied');
    expect(bashResult.className).toContain('state-failed');
    expect(bashResult.className).not.toContain('dim');

    const edit = lineWith('✎ Edit brain/index.md');
    expect(edit.querySelector('.log__detail')!.textContent).toBe(' +3 −2');
    expect(edit.querySelector('.log__detail')!.className).toContain('dim');
    expect(edit.querySelector('.log__result')).toBeNull();
    // No result ever stands on its own line.
    expect(screen.queryByText(/↳/)).toBeNull();
  });

  it('follows the bottom while scrolled there and shows ↓ n new when scrolled up; clicking it follows again', () => {
    const base = [ev('turn.started', { text: 'go' }, 0), ev('tool.started', { tool_name: 'Read', tool_use_id: 't1', input: { file_path: 'a.md' } }, 1)];
    const { container, rerender } = render(<Log events={base} />);
    const log = container.querySelector<HTMLElement>('.log')!;
    let top = 0;
    let height = 1000;
    Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(log, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(log, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });

    // At the bottom: new lines keep it there, no pill.
    const more = [...base, ev('tool.started', { tool_name: 'Read', tool_use_id: 't2', input: { file_path: 'b.md' } }, 2)];
    rerender(<Log events={more} />);
    expect(top).toBe(1000);
    expect(screen.queryByRole('button', { name: /new/ })).toBeNull();

    // Scrolled up: it stays put and counts the new lines (a delta growing a paragraph is not a new line).
    top = 300;
    fireEvent.scroll(log);
    height = 1200;
    const later = [
      ...more,
      ev('tool.started', { tool_name: 'Read', tool_use_id: 't3', input: { file_path: 'c.md' } }, 3),
      ev('message.delta', { text: 'Reading ' }, 4),
    ];
    rerender(<Log events={later} />);
    expect(top).toBe(300);
    expect(screen.getByRole('button', { name: '↓ 2 new' })).toBeTruthy();
    rerender(<Log events={[...later, ev('message.delta', { text: 'more.' }, 5)]} />);
    expect(screen.getByRole('button', { name: '↓ 2 new' })).toBeTruthy();
    rerender(<Log events={[...later, ev('message.delta', { text: 'more.' }, 5), ev('turn.completed', { status: 'success' }, 6)]} />);
    const pill = screen.getByRole('button', { name: '↓ 3 new' });

    // The pill jumps to the bottom and follows again.
    fireEvent.click(pill);
    expect(top).toBe(1200);
    expect(screen.queryByRole('button', { name: /new/ })).toBeNull();
    height = 1400;
    rerender(<Log events={[...later, ev('message.delta', { text: 'more.' }, 5), ev('turn.completed', { status: 'success' }, 6), ev('turn.started', { text: 'again' }, 7)]} />);
    expect(top).toBe(1400);

    // PgUp leaves the bottom; End follows again.
    fireEvent.keyDown(log, { key: 'PageUp' });
    expect(top).toBe(1400 - 180);
    fireEvent.keyDown(log, { key: 'End' });
    expect(top).toBe(1400);
  });
});

describe('Log markdown style', () => {
  it("draws the agent's text in the Markdown style setting and follows a change to it", () => {
    window.localStorage.removeItem('ando.settings');
    const events = [ev('message.completed', { text: '- [x] done' })];
    render(<Log events={events} />);
    expect(document.querySelector('.md')?.className).toBe('md md--terminal');
    act(() => saveSettings({ ...loadSettings(), markdown: 'document' }));
    expect(document.querySelector('.md')?.className).toBe('md md--document');
    window.localStorage.removeItem('ando.settings');
  });
});
