// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AGENT_ID, SESSION_ID, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

afterEach(() => window.localStorage.clear());

const sessionRow = () => screen.getByRole('row', { name: /librarian/ });
const openMenu = () =>
  act(() => {
    fireEvent.contextMenu(sessionRow(), { clientX: 120, clientY: 80 });
  });
const items = (menu: HTMLElement) => within(menu).getAllByRole('menuitem');
const label = (item: HTMLElement) => item.querySelector('.menu-item__label')!.textContent;

it('right-click on a session row opens the menu with the session sections; Esc closes', async () => {
  const { model, user } = renderApp(snapshot('sessions'));
  expect(sessionRow().closest('table')!.getAttribute('role')).toBe('grid');
  expect(sessionRow().getAttribute('aria-selected')).toBe('true');
  openMenu();
  const menu = screen.getByRole('menu');
  expect(menu.style.left).toBe('120px');
  expect(menu.style.top).toBe('80px');
  expect(items(menu).map(label)).toEqual([
    'Open',
    'Send a message',
    'Interrupt turn',
    'Stop session',
    'Resume',
    'Complete task',
    'Reopen task',
    'Go to agent · librarian',
    'Copy session id',
    'Show info',
    'Delete session…',
  ]);
  expect(within(menu).getAllByRole('separator')).toHaveLength(2);
  expect(items(menu)[0]!.querySelector('.menu-item__key')!.textContent).toBe('⏎');
  expect(items(menu).find((i) => label(i) === 'Show info')!.querySelector('.menu-item__key')!.textContent).toBe('⌘I');
  expect(model.select).toHaveBeenCalledWith('sessions', SESSION_ID);

  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();

  // The ⋯ on the row opens the same menu; a click outside closes it.
  await user.click(within(sessionRow()).getByRole('button', { name: 'More actions' }));
  expect(screen.getByRole('menu')).toBeTruthy();
  await user.click(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('a disabled item shows its reason and does not run on click', async () => {
  const { model, user } = renderApp(snapshot('sessions'));
  openMenu();
  const resume = items(screen.getByRole('menu')).find((i) => label(i) === 'Resume')!;
  expect(resume.getAttribute('aria-disabled')).toBe('true');
  expect(resume.title).toBe('session is not stopped');
  expect(resume.textContent).toContain('session is not stopped');
  await user.click(resume);
  expect(model.resume).not.toHaveBeenCalled();
  expect(screen.getByRole('menu')).toBeTruthy();
  const del = items(screen.getByRole('menu')).find((i) => label(i) === 'Delete session…')!;
  expect(del.className).toContain('menu-item--danger');
  expect(del.title).toBe('stop the session first');
});

it('a danger item asks inline; Enter runs it, Esc cancels', async () => {
  const { model, user } = renderApp(snapshot('sessions'));
  openMenu();
  await user.click(items(screen.getByRole('menu')).find((i) => label(i) === 'Stop session')!);
  const menu = screen.getByRole('menu');
  expect(menu.querySelector('.menu-confirm')!.textContent).toBe("Stop librarian's session?  [Enter] yes  [Esc] no");
  expect(within(menu).queryAllByRole('menuitem')).toHaveLength(0);
  await user.keyboard('{Enter}');
  expect(model.stopSession).toHaveBeenCalledWith(SESSION_ID);
  expect(screen.queryByRole('menu')).toBeNull();

  openMenu();
  await user.click(items(screen.getByRole('menu')).find((i) => label(i) === 'Stop session')!);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(model.stopSession).toHaveBeenCalledTimes(1);
});

it('a plain menu item runs on click and closes the menu', async () => {
  const { ui, user } = renderApp(snapshot('sessions'));
  openMenu();
  await user.click(items(screen.getByRole('menu')).find((i) => label(i) === 'Go to agent · librarian')!);
  expect(ui.goTo).toHaveBeenCalledWith('agents', AGENT_ID);
  expect(screen.queryByRole('menu')).toBeNull();
});

it('Mod+K opens the palette; typing "stop ses" filters to Stop session; Enter runs it', async () => {
  const { model, ui, user } = renderApp(snapshot('sessions'));
  await user.keyboard('{Meta>}k{/Meta}');
  const palette = screen.getByRole('dialog', { name: 'Everything' });
  const input = within(palette).getByRole('combobox');
  expect(document.activeElement).toBe(input);
  await user.type(input, 'stop ses');
  const options = within(palette).getAllByRole('option');
  expect(options.map((o) => o.querySelector('.palette__label')!.textContent)).toEqual(['Stop session']);
  expect(options[0]!.querySelector('.palette__key')!.textContent).toBe('x');
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('dialog', { name: 'Everything' })).toBeNull();
  // Stop session asks first (outside a menu: the confirm line).
  expect(ui.openConfirm).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alertdialog').textContent).toBe("Stop librarian's session?  [Enter] yes  [Esc] no");
  await user.keyboard('{Enter}');
  expect(model.stopSession).toHaveBeenCalledWith(SESSION_ID);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // The chosen entry comes first next time.
  expect(JSON.parse(window.localStorage.getItem('ando.palette.recent')!)).toEqual(['sessions.stop']);
  await user.keyboard('{Meta>}k{/Meta}');
  const first = within(screen.getByRole('dialog', { name: 'Everything' })).getAllByRole('option')[0]!;
  expect(first.querySelector('.palette__label')!.textContent).toBe('Stop session');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Everything' })).toBeNull();
});

it('↑/↓ move the palette highlight and a disabled entry shows its reason dim', async () => {
  const { user } = renderApp(snapshot('sessions'));
  await user.keyboard('{Meta>}k{/Meta}');
  const palette = screen.getByRole('dialog', { name: 'Everything' });
  await user.type(within(palette).getByRole('combobox'), 'resume');
  const resume = within(palette).getAllByRole('option')[0]!;
  expect(resume.getAttribute('aria-disabled')).toBe('true');
  expect(resume.textContent).toContain('session is not stopped');
  await user.clear(within(palette).getByRole('combobox'));
  const before = within(palette).getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true');
  await user.keyboard('{ArrowDown}');
  const after = within(palette).getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true');
  expect(after).toBe(before + 1);
});

it('a Go to agent entry switches to the Agents tab with that agent selected', async () => {
  const { model, user } = renderApp(snapshot('overview'));
  await user.keyboard('{Meta>}k{/Meta}');
  const palette = screen.getByRole('dialog', { name: 'Everything' });
  await user.type(within(palette).getByRole('combobox'), 'go to agent');
  const entry = within(palette).getAllByRole('option').find((o) => o.querySelector('.palette__label')!.textContent === 'Go to agent · librarian')!;
  expect(entry.querySelector('.palette__detail')!.textContent).toBe('claude-code');
  await user.click(entry);
  expect(model.setTab).toHaveBeenLastCalledWith('agents');
  expect(model.select).toHaveBeenLastCalledWith('agents', AGENT_ID);
  expect(screen.getByRole('tab', { name: 'Agents' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('dialog', { name: 'Everything' })).toBeNull();
});
