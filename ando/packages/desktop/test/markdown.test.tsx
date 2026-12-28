/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Markdown } from '../src/components/Markdown.js';

afterEach(cleanup);

describe('Markdown', () => {
  it('renders a GFM table as a real table with header cells and inline marks in cells', () => {
    render(<Markdown text={'| Skill | What it does |\n|---|---|\n| **dataviz** | Builds `charts` |\n| loop | Runs on an interval |'} />);
    const table = screen.getByRole('table');
    expect(table.querySelectorAll('th').length).toBe(2);
    expect(table.querySelectorAll('tbody tr').length).toBe(2);
    expect(table.querySelector('td strong')?.textContent).toBe('dataviz');
    expect(table.querySelector('td code')?.textContent).toBe('charts');
    expect(table.textContent).not.toContain('|');
  });

  it('renders headings, lists, emphasis, code spans and fenced code', () => {
    const { container } = render(<Markdown text={'## Plan\n\n1. First *step*\n2. Second\n\n- a\n- b\n\n```ts\nconst x = 1;\n```\n\nDone with `pnpm test`.'} />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Plan');
    expect(container.querySelectorAll('ol li').length).toBe(2);
    expect(container.querySelectorAll('ul li').length).toBe(2);
    expect(container.querySelector('em')?.textContent).toBe('step');
    expect(container.querySelector('pre code')?.textContent).toBe('const x = 1;');
    expect(container.querySelector('pre')?.getAttribute('data-lang')).toBe('ts');
    expect(container.querySelector('p code')?.textContent).toBe('pnpm test');
  });

  it('never injects HTML: tags and entities in the text show as text, and nothing uses innerHTML', () => {
    const { container } = render(<Markdown text={'<img src=x onerror="alert(1)"> and &lt;b&gt; plus <b>bold</b>'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.textContent).toContain('<b>');
    // Entities decode to the characters they name, as a reader expects.
    expect(container.textContent).toContain(' and <b> plus ');
  });

  it('a link is never a navigable anchor: terminal style shows its text with the destination as the tooltip, document style the destination after it', () => {
    const { container } = render(<Markdown text={'See [the docs](https://example.com/x).'} />);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe('See the docs.');
    expect(container.querySelector('.md__link')?.getAttribute('title')).toBe('https://example.com/x');
    const { container: doc } = render(<Markdown text={'See [the docs](https://example.com/x).'} style="document" />);
    expect(doc.textContent).toBe('See the docs (https://example.com/x).');
  });

  it('task boxes are [x] / [ ] in terminal style and ☑ / ☐ in document style; the style names the root class', () => {
    const { container } = render(<Markdown text={'- [x] done\n- [ ] open'} />);
    expect(container.firstElementChild?.className).toBe('md md--terminal');
    expect([...container.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['[x] done', '[ ] open']);
    const { container: doc } = render(<Markdown text={'- [x] done\n- [ ] open'} style="document" />);
    expect(doc.firstElementChild?.className).toBe('md md--document');
    expect([...doc.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['☑ done', '☐ open']);
  });

  it('plain text comes through unchanged, including trailing spaces and hard line breaks', () => {
    const { container } = render(<Markdown text={'First part. '} />);
    expect(container.textContent).toBe('First part. ');
    const { container: two } = render(<Markdown text={'line one\nline two'} />);
    expect(two.textContent).toBe('line one\nline two');
  });
});
