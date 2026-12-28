// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImageTools } from '../src/tabs/sessions/attachments.js';
import { Composer } from '../src/tabs/sessions/Composer.js';
import type { Composed } from '../src/tabs/sessions/slash.js';

/** No decoding: every image is 800×600 and its bytes are the file's. */
const tools: ImageTools = {
  probe: async () => ({ width: 800, height: 600 }),
  scale: async (b) => b,
  toDataUrl: async (b) => `data:${b.type};base64,${Buffer.from(await b.arrayBuffer()).toString('base64')}`,
};
const png = (name: string, text = 'png'): File => new File([Buffer.from(text)], name, { type: 'image/png' });
const b64 = (text: string): string => Buffer.from(text).toString('base64');

/** A paste (or drop) carrying `files`; a paste with no files carries text. */
const clip = (files: File[], text = ''): Record<string, unknown> => ({
  items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
  files,
  types: files.length > 0 ? ['Files'] : ['text/plain'],
  getData: () => text,
});

function setup(over: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onRun = vi.fn(async (_c: Composed): Promise<boolean> => true);
  const onReject = vi.fn();
  const user = userEvent.setup();
  render(<Composer agent="librarian" busy={false} readOnly={null} onRun={onRun} onReject={onReject} imageTools={tools} {...over} />);
  const box = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
  const chips = (): string[] => [...document.querySelectorAll<HTMLElement>('.attachment')].map((c) => c.dataset['attachment'] ?? '');
  const paste = async (files: File[]): Promise<void> => {
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: clip(files) });
    });
    if (files.length > 0) await waitFor(() => expect(chips().length).toBeGreaterThan(0));
  };
  return { onRun, onReject, user, box, chips, paste };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Composer attachments', () => {
  it('a pasted image waits as a chip with its thumbnail, name and size; Enter sends it with the text and clears both', async () => {
    const { onRun, user, box, chips, paste } = setup();
    await paste([png('image.png', 'hello')]);
    expect(chips()).toEqual(['pasted-1.png']);
    const chip = document.querySelector<HTMLElement>('.attachment')!;
    expect(chip.querySelector('img')!.getAttribute('src')).toBe(`data:image/png;base64,${b64('hello')}`);
    expect(chip.textContent).toContain('5 B');
    expect(screen.getByText('⏎ send with images · ⇧⏎ newline')).toBeTruthy();

    await user.type(box(), 'what is this?{Enter}');
    expect(onRun).toHaveBeenCalledWith({
      kind: 'send',
      text: 'what is this?',
      attachments: [{ kind: 'image', media_type: 'image/png', name: 'pasted-1.png', data: b64('hello') }],
    });
    await waitFor(() => expect(chips()).toEqual([]));
    expect(box().value).toBe('');
    expect(screen.getByText('⏎ send · ⇧⏎ newline')).toBeTruthy();
  });

  it('a text paste goes into the box as usual', async () => {
    const { box, chips } = setup();
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: clip([], 'plain text') });
    });
    expect(chips()).toEqual([]);
  });

  it('Enter with only images sends them with empty text; × removes a chip; a failed send keeps the chips', async () => {
    const { onRun, user, box, chips, paste } = setup();
    await paste([png('a.png'), png('b.png')]);
    await waitFor(() => expect(chips()).toEqual(['a.png', 'b.png']));
    await user.click(screen.getByRole('button', { name: 'Remove a.png' }));
    expect(chips()).toEqual(['b.png']);
    await user.click(box());

    onRun.mockResolvedValueOnce(false);
    await user.keyboard('{Enter}');
    expect(onRun).toHaveBeenLastCalledWith({ kind: 'send', text: '', attachments: [expect.objectContaining({ name: 'b.png' })] });
    expect(chips()).toEqual(['b.png']);
    await user.keyboard('{Enter}');
    expect(onRun).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(chips()).toEqual([]));
  });

  it('a dropped image attaches too; a slash command runs without touching the chips; busy keeps everything', async () => {
    const { onRun, user, box, chips, paste } = setup();
    await act(async () => {
      fireEvent.drop(document.querySelector('.composer-wrap')!, { dataTransfer: clip([png('shot.png')]) });
    });
    await waitFor(() => expect(chips()).toEqual(['shot.png']));

    await user.type(box(), '/help{Enter}');
    expect(onRun).toHaveBeenLastCalledWith({ kind: 'help' });
    expect(chips()).toEqual(['shot.png']);
    expect(box().value).toBe('');

    document.body.innerHTML = '';
    const busy = setup({ busy: true });
    await busy.paste([png('x.png')]);
    await busy.user.keyboard('{Enter}');
    expect(busy.onRun).not.toHaveBeenCalled();
    expect(busy.chips()).toEqual(['x.png']);
    void paste;
  });

  it('an image that cannot be attached is reported through onReject', async () => {
    const huge = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' });
    const { onReject, box, chips } = setup();
    await act(async () => {
      fireEvent.paste(box(), { clipboardData: clip([huge]) });
    });
    await waitFor(() => expect(onReject).toHaveBeenCalledWith('huge.png is 5 MB; images may be at most 5 MB'));
    expect(chips()).toEqual([]);
  });
});
