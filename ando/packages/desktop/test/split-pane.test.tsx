// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SplitPane } from '../src/components/SplitPane.js';

beforeEach(() => {
  // jsdom lays nothing out: the pane is 1000px wide.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const pane = (id = 'sessions') => (
  <SplitPane id={id} min={[320, 360]} initial={0.45}>
    {[<div key="l">list</div>, <div key="r">detail</div>]}
  </SplitPane>
);
const left = () => screen.getByText('list').parentElement!;
const divider = () => screen.getByRole('separator');
const stored = (id: string) => window.localStorage.getItem(`ando.split.${id}`);
// Pointer capture routes the move and the release to the divider (jsdom has no capture, so dispatch there).
const press = (x: number) => fireEvent.pointerDown(divider(), { clientX: x, button: 0, pointerId: 1 });
const moveTo = (el: Element, x: number) => fireEvent.pointerMove(el, { clientX: x, pointerId: 1 });
const release = (el: Element, x: number) => fireEvent.pointerUp(el, { clientX: x, pointerId: 1 });
const drag = (from: number, to: number) =>
  act(() => {
    press(from);
    moveTo(divider(), to);
    release(divider(), to);
  });

it('dragging the divider 100px changes the left width and writes ando.split.sessions', () => {
  render(pane());
  expect(left().style.flexBasis).toBe('45%');
  act(() => {
    press(450);
    moveTo(divider(), 500);
  });
  expect(left().style.flexBasis).toBe('50%');
  expect(stored('sessions')).toBeNull();
  act(() => {
    release(divider(), 550);
  });
  expect(left().style.flexBasis).toBe('55%');
  expect(JSON.parse(stored('sessions')!)).toBe(0.55);
  expect(divider().getAttribute('aria-valuenow')).toBe('55');
});

it('a stored ratio is applied on mount', () => {
  window.localStorage.setItem('ando.split.sessions', '0.3');
  render(pane());
  expect(left().style.flexBasis).toBe('30%');
});

it('the left pane never goes below its minimum, nor the right below its own', () => {
  render(pane());
  drag(450, 0);
  expect(left().style.flexBasis).toBe('32%');
  drag(320, 1000);
  expect(left().style.flexBasis).toBe('64%');
  expect(left().style.minWidth).toBe('320px');
});

it('a new id in the same place reads its own ratio and leaves the old key alone', () => {
  const { rerender } = render(pane('sessions'));
  drag(450, 550);
  expect(JSON.parse(stored('sessions')!)).toBe(0.55);
  rerender(pane('agents'));
  expect(left().style.flexBasis).toBe('45%');
  drag(450, 400);
  expect(JSON.parse(stored('agents')!)).toBe(0.4);
  expect(JSON.parse(stored('sessions')!)).toBe(0.55);

  window.localStorage.setItem('ando.split.skills', '0.6');
  rerender(pane('skills'));
  expect(left().style.flexBasis).toBe('60%');
});

it('a drag under way when the pane is replaced commits nothing', () => {
  const { rerender } = render(pane('sessions'));
  const old = divider();
  act(() => {
    press(450);
    moveTo(old, 500);
  });
  rerender(pane('agents'));
  act(() => {
    moveTo(old, 600);
    release(old, 600);
  });
  expect(stored('sessions')).toBeNull();
  expect(stored('agents')).toBeNull();
  expect(left().style.flexBasis).toBe('45%');
  expect(document.body.classList.contains('is-resizing')).toBe(false);
});

it('the divider is not a Tab stop; once clicked, ←/→ move it 2% and a double-click resets it', () => {
  render(pane());
  expect(divider().tabIndex).toBe(-1);
  act(() => {
    press(450);
    release(divider(), 450);
  });
  expect(document.activeElement).toBe(divider());
  fireEvent.keyDown(divider(), { key: 'ArrowRight' });
  expect(left().style.flexBasis).toBe('47%');
  fireEvent.keyDown(divider(), { key: 'ArrowLeft' });
  fireEvent.keyDown(divider(), { key: 'ArrowLeft' });
  expect(left().style.flexBasis).toBe('43%');
  expect(JSON.parse(stored('sessions')!)).toBe(0.43);
  fireEvent.doubleClick(divider());
  expect(left().style.flexBasis).toBe('45%');
  expect(JSON.parse(stored('sessions')!)).toBe(0.45);
});
