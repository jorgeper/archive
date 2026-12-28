// @vitest-environment jsdom
import { AndoError } from '@ando/protocol';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { memorySearchForm } from '../src/actions/memory.js';
import { findAction, formOf } from '../src/actions/registry.js';
import { Chips } from '../src/components/Chips.js';
import { Form } from '../src/components/Form.js';
import { Picker } from '../src/components/Picker.js';
import type { FormSpec, FormValues } from '../src/forms/spec.js';
import { initialValues, validate } from '../src/forms/validate.js';
import { context } from './helpers/action-context.js';
import { snapshot } from './helpers/fixtures.js';
import { renderApp, spyNative } from './helpers/render.js';

type Submit = (values: FormValues, button: 'submit' | 'secondary') => Promise<void>;

function mount(spec: FormSpec, opts: { onSubmit?: Submit; initial?: FormValues; platform?: 'macos' | 'windows' | 'linux' } = {}) {
  const native = spyNative(opts.platform);
  const onSubmit = vi.fn<Submit>(opts.onSubmit ?? (async () => {}));
  const onCancel = vi.fn();
  const user = userEvent.setup();
  const view = render(<Form spec={spec} onSubmit={onSubmit} onCancel={onCancel} native={native} {...(opts.initial === undefined ? {} : { initial: opts.initial })} />);
  return { ...view, native, onSubmit, onCancel, user };
}

const EVERY: FormSpec = {
  title: 'Every kind',
  submit: 'Save',
  fields: [
    { kind: 'text', key: 'name', label: 'Name', placeholder: 'lowercase', required: true, hint: 'Shown in lists.' },
    { kind: 'text', key: 'notes', label: 'Notes', multiline: true, mono: true },
    {
      kind: 'select',
      key: 'type',
      label: 'Type',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ],
      initial: 'b',
    },
    { kind: 'path', key: 'ws', label: 'Workspace', pick: 'folder', initial: '/tmp/ws' },
    {
      kind: 'chips',
      key: 'skills',
      label: 'Skills',
      options: [
        { value: 'x', label: 'xray' },
        { value: 'y', label: 'yankee' },
      ],
      initial: ['x'],
    },
    { kind: 'kv', key: 'env', label: 'Environment', help: 'Each value names a variable.' },
    { kind: 'toggle', key: 'replace', label: 'Replace a skill of the same name', initial: true },
    { kind: 'number', key: 'limit', label: 'Limit', min: 1, max: 50, initial: 10 },
  ],
};

describe('validate and initialValues', () => {
  it('initialValues takes each kind’s initial or its empty value; a select defaults to its first option', () => {
    expect(initialValues(EVERY)).toEqual({ name: '', notes: '', type: 'b', ws: '/tmp/ws', skills: ['x'], env: {}, replace: true, limit: 10 });
    const first: FormSpec = { title: 't', submit: 's', fields: [{ kind: 'select', key: 's', label: 'S', options: () => [{ value: 'q', label: 'Q' }] }] };
    expect(initialValues(first)).toEqual({ s: 'q' });
  });

  it('validate: required, absolute paths, number bounds, select options; hidden fields are skipped', () => {
    const v = { ...initialValues(EVERY) };
    expect(validate(EVERY, v)).toEqual({ name: 'required' });
    expect(validate(EVERY, { ...v, name: 'n', ws: 'relative/dir', limit: 0, type: 'zzz' })).toEqual({
      ws: 'must be an absolute path',
      limit: 'must be at least 1',
      type: 'not one of the options',
    });
    expect(validate(EVERY, { ...v, name: 'n', limit: 51 })).toEqual({ limit: 'must be at most 50' });
    for (const ok of ['/Users/me/My Projects/ünïcode', 'C:\\work', 'd:/work', '']) expect(validate(EVERY, { ...v, name: 'n', ws: ok })).toEqual({});
    const hidden: FormSpec = { title: 't', submit: 's', fields: [{ kind: 'text', key: 'url', label: 'URL', required: true, when: () => false }] };
    expect(validate(hidden, { url: '' })).toEqual({});
  });
});

describe('<Form>', () => {
  it('renders every field kind with its label and initial value', () => {
    const { container } = mount(EVERY, { initial: { name: 'librarian' } });
    const form = screen.getByRole('form', { name: 'Every kind' });
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.value).toBe('librarian');
    expect(name.placeholder).toBe('lowercase');
    expect(name.getAttribute('data-focus')).toBe('form');
    expect(document.activeElement).toBe(name);
    expect(screen.getByText('Shown in lists.')).toBeTruthy();
    const notes = screen.getByLabelText('Notes');
    expect(notes.tagName).toBe('TEXTAREA');
    expect(notes.className).toContain('mono');
    expect((screen.getByLabelText('Type') as HTMLSelectElement).value).toBe('b');
    expect((screen.getByLabelText('Workspace') as HTMLInputElement).value).toBe('/tmp/ws');
    expect(screen.getByRole('button', { name: 'Choose folder…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'xray' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'yankee' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('Each value names a variable.')).toBeTruthy();
    expect(screen.getByLabelText('Environment name 1')).toBeTruthy();
    expect((screen.getByLabelText('Replace a skill of the same name') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Limit') as HTMLInputElement).value).toBe('10');
    expect(within(form).getAllByRole('button', { name: /Save|Cancel/ }).map((b) => b.textContent)).toEqual(['Save', 'Cancel']);
    // Only the first field carries the focus marker.
    expect(container.querySelectorAll('[data-focus="form"]')).toHaveLength(1);
  });

  it('renders the registry’s forms: sessions.new, the launcher, mcp.add and memory.search', () => {
    const { ctx } = context('sessions');
    ctx.snapshot.server.status = { config: { default_harness: 'fake', max_concurrent_sessions: 4 }, harnesses: ['fake', 'claude-code'] } as never;
    const sessions = mount(formOf(findAction('sessions.new'), ctx)!);
    expect((screen.getByLabelText('Agent') as HTMLSelectElement).value).toBe('librarian');
    expect((screen.getByLabelText('Harness') as HTMLSelectElement).value).toBe('fake');
    expect((screen.getByLabelText('Workspace') as HTMLInputElement).placeholder).toBe('a folder (the agent has no default)');
    expect((screen.getByLabelText('Model') as HTMLInputElement).placeholder).toBe('agent default (claude-sonnet-5-5)');
    expect(screen.getAllByRole('option', { name: /agent default/ }).length).toBeGreaterThan(0);
    sessions.unmount();

    const launcher = mount(formOf(findAction('agents.new'), context('agents').ctx)!);
    expect(screen.getByRole('button', { name: 'Create and start' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create only' })).toBeTruthy();
    expect(screen.queryByLabelText('Harness')).toBeNull();
    launcher.unmount();

    const mcp = mount(formOf(findAction('mcp.add'), context('mcp').ctx)!);
    expect(screen.getByLabelText('Command')).toBeTruthy();
    expect(screen.queryByLabelText('URL')).toBeNull();
    mcp.unmount();

    const memory = mount(memorySearchForm(context('memory').ctx.snapshot.agents[0]!));
    expect((screen.getByLabelText('Limit') as HTMLInputElement).value).toBe('10');
    memory.unmount();
  });

  it('required text blocks submit with "required" inline and keeps focus', async () => {
    const spec: FormSpec = {
      title: 'Add skill',
      submit: 'Add skill',
      fields: [
        { kind: 'text', key: 'name', label: 'Name', required: true },
        { kind: 'toggle', key: 'replace', label: 'Replace', initial: false },
      ],
    };
    const { user, onSubmit } = mount(spec);
    const name = screen.getByLabelText('Name');
    expect(screen.queryByText('required')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add skill' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('required').className).toContain('form-field__error');
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    await user.type(name, 'notes');
    expect(screen.queryByText('required')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add skill' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'notes', replace: false }, 'submit');
  });

  it('path: Choose folder… calls native.pickFolder and fills the absolute path; a typed relative path shows "must be an absolute path"', async () => {
    const spec: FormSpec = { title: 'Pick', submit: 'Go', fields: [{ kind: 'path', key: 'workspace', label: 'Workspace', pick: 'folder' }] };
    const { user, native, onSubmit } = mount(spec);
    const input = screen.getByLabelText('Workspace') as HTMLInputElement;
    await user.type(input, 'projects/notes');
    await user.tab();
    expect(screen.getByText('must be an absolute path')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onSubmit).not.toHaveBeenCalled();

    const picked = '/Users/me/My Projects/ünïcode';
    native.pickFolder.mockResolvedValueOnce(picked as never);
    await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
    expect(native.pickFolder).toHaveBeenCalledWith({ title: 'Workspace' });
    expect(input.value).toBe(picked);
    expect(screen.queryByText('must be an absolute path')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onSubmit).toHaveBeenCalledWith({ workspace: picked }, 'submit');

    // A cancelled dialog leaves the value alone; a file field uses pickFile.
    await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
    expect(input.value).toBe(picked);
  });

  it('path pick "file" opens pickFile', async () => {
    const spec: FormSpec = { title: 'File', submit: 'Go', fields: [{ kind: 'path', key: 'file', label: 'Definition file', pick: 'file' }] };
    const { user, native } = mount(spec);
    native.pickFile.mockResolvedValueOnce('/defs/gh.yaml' as never);
    await user.click(screen.getByRole('button', { name: 'Choose file…' }));
    expect(native.pickFile).toHaveBeenCalledWith({ title: 'Definition file' });
    expect((screen.getByLabelText('Definition file') as HTMLInputElement).value).toBe('/defs/gh.yaml');
  });

  it('a failing native dialog is the field’s inline problem (no unhandled rejection); the next pick or edit clears it', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const spec: FormSpec = { title: 'Pick', submit: 'Go', fields: [{ kind: 'path', key: 'workspace', label: 'Workspace', pick: 'folder' }] };
      const { user, native } = mount(spec);
      native.pickFolder.mockRejectedValueOnce(new AndoError('E_INTERNAL', 'dialog plugin unavailable') as never);
      await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
      const problem = screen.getByText('E_INTERNAL: dialog plugin unavailable');
      expect(problem.className).toContain('form-field__error');
      const input = screen.getByLabelText('Workspace');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toBe(problem.id);

      native.pickFolder.mockResolvedValueOnce('/Users/me/notes' as never);
      await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
      expect(screen.queryByText('E_INTERNAL: dialog plugin unavailable')).toBeNull();
      expect((input as HTMLInputElement).value).toBe('/Users/me/notes');

      native.pickFolder.mockRejectedValueOnce(new Error('ipc closed') as never);
      await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
      expect(screen.getByText('ipc closed')).toBeTruthy();
      await user.type(input, '/x');
      expect(screen.queryByText('ipc closed')).toBeNull();
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('the hint describes its control alongside the inline error', async () => {
    const spec: FormSpec = { title: 'Skill', submit: 'Go', fields: [{ kind: 'path', key: 'path', label: 'Folder', pick: 'folder', hint: 'A folder with a SKILL.md.' }] };
    const { user } = mount(spec);
    const input = screen.getByLabelText('Folder');
    const hint = screen.getByText('A folder with a SKILL.md.');
    expect(hint.id).not.toBe('');
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
    await user.type(input, 'relative');
    await user.click(screen.getByRole('button', { name: 'Go' }));
    const error = screen.getByText('must be an absolute path');
    expect(input.getAttribute('aria-describedby')).toBe(`${error.id} ${hint.id}`);
  });

  it('select with allowCustom accepts free text; without it refuses a non-option', async () => {
    const custom: FormSpec = {
      title: 'Pick a model',
      submit: 'Go',
      fields: [
        {
          kind: 'select',
          key: 'model',
          label: 'Model',
          allowCustom: true,
          initial: '',
          options: [
            { value: '', label: 'agent default' },
            { value: 'claude-opus-5-5', label: 'claude-opus-5-5' },
          ],
        },
      ],
    };
    const a = mount(custom);
    await a.user.type(screen.getByLabelText('Model'), 'my-own-model');
    await a.user.click(screen.getByRole('button', { name: 'Go' }));
    expect(a.onSubmit).toHaveBeenCalledWith({ model: 'my-own-model' }, 'submit');
    a.unmount();

    const strict: FormSpec = {
      title: 'Pick an effort',
      submit: 'Go',
      fields: [
        {
          kind: 'select',
          key: 'effort',
          label: 'Effort',
          initial: 'extreme',
          options: [
            { value: 'low', label: 'low' },
            { value: 'high', label: 'high' },
          ],
        },
      ],
    };
    const b = mount(strict);
    const select = screen.getByLabelText('Effort') as HTMLSelectElement;
    // The value that is not an option shows as itself (disabled), not as the first option.
    expect(select.value).toBe('extreme');
    await b.user.click(screen.getByRole('button', { name: 'Go' }));
    expect(b.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('not one of the options')).toBeTruthy();
    await b.user.selectOptions(select, 'high');
    await b.user.click(screen.getByRole('button', { name: 'Go' }));
    expect(b.onSubmit).toHaveBeenCalledWith({ effort: 'high' }, 'submit');
  });

  it('chips toggle on click and filter by typing; kv adds a row on Enter in the last row and removes on Backspace of an empty key', async () => {
    const names = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
    const spec: FormSpec = {
      title: 'Chips and kv',
      submit: 'Go',
      fields: [
        { kind: 'chips', key: 'skills', label: 'Skills', options: names.map((n) => ({ value: n, label: n })), initial: ['alpha'] },
        { kind: 'kv', key: 'env', label: 'Environment', help: 'names a variable' },
      ],
    };
    const { user, onSubmit } = mount(spec);
    await user.click(screen.getByRole('button', { name: 'bravo' }));
    expect(screen.getByRole('button', { name: 'bravo' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'alpha' }));
    expect(screen.getByRole('button', { name: 'alpha' }).getAttribute('aria-pressed')).toBe('false');

    await user.type(screen.getByLabelText('Filter Skills'), 'ch');
    expect(screen.queryByRole('button', { name: 'delta' })).toBeNull();
    expect(screen.getByRole('button', { name: 'charlie' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'echo' })).toBeTruthy();
    // A chosen chip stays in view while filtering.
    expect(screen.getByRole('button', { name: 'bravo' })).toBeTruthy();
    // Enter in the filter chooses the first match and clears the filter.
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'charlie' }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText('Filter Skills') as HTMLInputElement).value).toBe('');

    await user.type(screen.getByLabelText('Environment name 1'), 'GITHUB_TOKEN');
    await user.type(screen.getByLabelText('Environment value 1'), 'GH_PAT{Enter}');
    const second = screen.getByLabelText('Environment name 2');
    expect(document.activeElement).toBe(second);
    await user.type(second, 'API');
    await user.keyboard('{Enter}');
    const third = screen.getByLabelText('Environment name 3');
    // An empty name with a value: Backspace keeps the row (the name is being retyped).
    await user.type(screen.getByLabelText('Environment value 3'), 'KEEP');
    await user.click(third);
    await user.keyboard('{Backspace}');
    expect(screen.getByLabelText('Environment name 3')).toBe(third);
    expect((screen.getByLabelText('Environment value 3') as HTMLInputElement).value).toBe('KEEP');
    await user.clear(screen.getByLabelText('Environment value 3'));
    await user.click(third);
    await user.keyboard('{Backspace}');
    expect(screen.queryByLabelText('Environment name 3')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Environment value 2'));

    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onSubmit).toHaveBeenCalledWith({ skills: ['bravo', 'charlie'], env: { GITHUB_TOKEN: 'GH_PAT', API: '' } }, 'submit');
  });

  it('when: fields hidden by when are omitted from the values', async () => {
    const { user, onSubmit } = mount(formOf(findAction('mcp.add'), context('mcp').ctx)!);
    await user.type(screen.getByLabelText('Name'), 'github');
    await user.type(screen.getByLabelText('Command'), 'gh-mcp');
    await user.selectOptions(screen.getByLabelText('Type'), 'http');
    expect(screen.queryByLabelText('Command')).toBeNull();
    expect(screen.queryByLabelText('Headers name 1')).toBeTruthy();
    await user.type(screen.getByLabelText('URL'), 'https://mcp.example.com');
    await user.click(screen.getByRole('button', { name: 'Add server' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'github', type: 'http', url: 'https://mcp.example.com', headers: {}, replace: false }, 'submit');
  });

  it('Enter moves to the next field and submits on the last; Mod+Enter submits from a multiline; Esc cancels', async () => {
    const spec: FormSpec = {
      title: 'Keys',
      submit: 'Go',
      fields: [
        { kind: 'text', key: 'name', label: 'Name' },
        { kind: 'text', key: 'task', label: 'Task', multiline: true },
        { kind: 'select', key: 'type', label: 'Type', options: [{ value: 'a', label: 'A' }] },
        { kind: 'text', key: 'last', label: 'Last' },
      ],
    };
    const mac = mount(spec);
    await mac.user.keyboard('n{Enter}');
    expect(document.activeElement).toBe(screen.getByLabelText('Task'));
    await mac.user.keyboard('line one{Enter}line two');
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe('line one\nline two');
    expect(mac.onSubmit).not.toHaveBeenCalled();
    await mac.user.keyboard('{Meta>}{Enter}{/Meta}');
    expect(mac.onSubmit).toHaveBeenCalledWith({ name: 'n', task: 'line one\nline two', type: 'a', last: '' }, 'submit');
    // Ctrl+Enter is not Mod on macOS.
    await mac.user.keyboard('{Control>}{Enter}{/Control}');
    expect(mac.onSubmit).toHaveBeenCalledTimes(1);
    await mac.user.click(screen.getByLabelText('Type'));
    await mac.user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByLabelText('Last'));
    await mac.user.keyboard('{Enter}');
    expect(mac.onSubmit).toHaveBeenCalledTimes(2);
    await mac.user.keyboard('{Escape}');
    expect(mac.onCancel).toHaveBeenCalledTimes(1);
    mac.unmount();

    const win = mount(spec, { platform: 'windows' });
    await win.user.click(screen.getByLabelText('Task'));
    await win.user.keyboard('{Control>}{Enter}{/Control}');
    expect(win.onSubmit).toHaveBeenCalledTimes(1);
    // Enter on a button presses that button.
    screen.getByRole('button', { name: 'Cancel' }).focus();
    await win.user.keyboard('{Enter}');
    expect(win.onCancel).toHaveBeenCalledTimes(1);
  });

  it('a rejected submit shows CODE: message under the buttons and keeps the values', async () => {
    let reject: (err: unknown) => void = () => {};
    const spec: FormSpec = { title: 'Add', submit: 'Add', fields: [{ kind: 'text', key: 'name', label: 'Name', required: true }] };
    const { user, onSubmit, container } = mount(spec, {
      onSubmit: () =>
        new Promise<void>((_, rej) => {
          reject = rej;
        }),
    });
    await user.type(screen.getByLabelText('Name'), 'github');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    // In flight: the buttons are disabled.
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => reject(new AndoError('E_CONFLICT', 'mcp server github exists')));
    const error = screen.getByRole('alert');
    expect(error.textContent).toBe('E_CONFLICT: mcp server github exists');
    expect(error.className).toContain('form-error');
    // Under the buttons.
    const buttons = container.querySelector('.form-buttons')!;
    expect(buttons.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('github');
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false);

    // A plain Error shows its message; a new attempt clears the old line first.
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => reject(new Error('socket closed')));
    expect(screen.getByRole('alert').textContent).toBe('socket closed');
  });

  it('busy and error props (the shell’s overlay state) disable the buttons and show the line', () => {
    const spec: FormSpec = { title: 'Add', submit: 'Add', fields: [{ kind: 'text', key: 'name', label: 'Name' }] };
    const native = spyNative();
    const props = { spec, native, onSubmit: vi.fn(async () => {}), onCancel: vi.fn() };
    const { rerender } = render(<Form {...props} busy />);
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
    expect(props.onSubmit).not.toHaveBeenCalled();
    // Cancel is disabled while busy, and so is Esc.
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' });
    expect(props.onCancel).not.toHaveBeenCalled();
    rerender(<Form {...props} busy={false} error="E_VALIDATION: name is required" />);
    expect(screen.getByRole('alert').textContent).toBe('E_VALIDATION: name is required');
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it('the secondary button submits with button "secondary"', async () => {
    const spec: FormSpec = { title: 'New agent', submit: 'Create and start', secondary: 'Create only', danger: false, fields: [{ kind: 'text', key: 'name', label: 'Name' }] };
    const { user, onSubmit } = mount(spec);
    await user.type(screen.getByLabelText('Name'), 'scout');
    await user.click(screen.getByRole('button', { name: 'Create only' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'scout' }, 'secondary');
  });

  it('a danger form paints its submit button red', () => {
    mount({ title: 'Delete', submit: 'Delete', danger: true, fields: [{ kind: 'toggle', key: 'force', label: 'Force' }] });
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain('btn--danger');
  });
});

describe('<Chips> and <Picker>', () => {
  it('Chips: × on a chosen chip removes it; without filterable there is no filter box', async () => {
    function Host() {
      const [value, setValue] = useState<string[]>(['a', 'b']);
      return (
        <Chips
          options={[
            { value: 'a', label: 'apple', hint: 'a fruit' },
            { value: 'b', label: 'banana' },
          ]}
          value={value}
          onChange={setValue}
        />
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'apple' }).getAttribute('title')).toBe('a fruit');
    await user.click(screen.getByRole('button', { name: 'apple' }).querySelector('.chip__x')!);
    expect(screen.getByRole('button', { name: 'apple' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'banana' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('Picker: typing filters, arrows move, Enter picks, Esc closes, a click picks', async () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    const options = [
      { value: 'note-taking', label: 'note-taking', hint: 'notes' },
      { value: 'web-search', label: 'web-search' },
      { value: 'news', label: 'news' },
    ];
    render(<Picker title="Add skill" options={options} onPick={onPick} onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Add skill' });
    const filter = within(dialog).getByRole('combobox');
    expect(document.activeElement).toBe(filter);
    await user.keyboard('n');
    expect(within(dialog).getAllByRole('option').map((o) => o.textContent?.split('notes')[0])).toEqual(['note-taking', 'news']);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onPick).toHaveBeenLastCalledWith('news');
    await user.keyboard('zzz');
    expect(within(dialog).getByText('no matches')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.clear(filter);
    await user.click(within(dialog).getByRole('option', { name: /web-search/ }));
    expect(onPick).toHaveBeenLastCalledWith('web-search');
  });
});

describe('the shell’s form sheet', () => {
  it('sessions.new: the picked folder (spaces, unicode) reaches createSession unchanged; a typed relative path never does', async () => {
    const { model, native, user } = renderApp(snapshot('sessions'));
    act(() => {
      fireEvent.keyDown(document.body, { key: 'N', metaKey: true });
    });
    const sheet = screen.getByRole('dialog', { name: 'New session' });
    const task = within(sheet).getByLabelText('Task');
    expect(task.getAttribute('data-focus')).toBe(null);
    expect(document.activeElement).toBe(within(sheet).getByLabelText('Agent'));
    await user.type(task, 'file my notes');
    await user.type(within(sheet).getByLabelText('Workspace'), 'notes');
    await user.click(within(sheet).getByRole('button', { name: 'Start session' }));
    expect(within(sheet).getByText('must be an absolute path')).toBeTruthy();
    expect(model.createSession).not.toHaveBeenCalled();

    const picked = '/Users/me/My Projects/ünïcode';
    native.pickFolder.mockResolvedValueOnce(picked as never);
    await user.click(within(sheet).getByRole('button', { name: 'Choose folder…' }));
    await user.click(within(sheet).getByRole('button', { name: 'Start session' }));
    expect(model.createSession).toHaveBeenCalledWith({ agent: 'librarian', task: 'file my notes', workspace: picked });
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
  });

  it('a supervisor refusal stays in the sheet under the buttons; Create only passes the secondary label as __button', async () => {
    const { model, user } = renderApp(snapshot('agents'));
    model.request.mockRejectedValueOnce(new AndoError('E_CONFLICT', 'agent scout exists'));
    act(() => {
      fireEvent.keyDown(document.body, { key: 'N', metaKey: true, shiftKey: true });
    });
    const sheet = screen.getByRole('dialog', { name: 'New agent' });
    await user.type(within(sheet).getByLabelText('Task'), 'scout the repo');
    // The task suggested a name; the user names the agent instead.
    expect((within(sheet).getByLabelText('Name') as HTMLInputElement).value).toBe('scout-repo');
    await user.clear(within(sheet).getByLabelText('Name'));
    await user.type(within(sheet).getByLabelText('Name'), 'scout');
    await user.click(within(sheet).getByRole('button', { name: 'Create only' }));
    expect(model.request).toHaveBeenCalledWith('agent.create', expect.objectContaining({ definition: expect.objectContaining({ name: 'scout' }) }));
    expect(within(sheet).getByRole('alert').textContent).toBe('E_CONFLICT: agent scout exists');
    expect((within(sheet).getByLabelText('Name') as HTMLInputElement).value).toBe('scout');
    expect(model.createSession).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole('button', { name: 'Create only' }));
    expect(screen.queryByRole('dialog', { name: 'New agent' })).toBeNull();
    expect(model.toast).toHaveBeenCalledWith('ok', 'created agent scout');
  });

  it('Esc in the sheet closes it', async () => {
    const { user } = renderApp(snapshot('sessions'));
    act(() => {
      fireEvent.keyDown(document.body, { key: 'N', metaKey: true });
    });
    expect(screen.getByRole('dialog', { name: 'New session' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
  });
});
