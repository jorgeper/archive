// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme } from '../src/theme/index.js';

function Probe() {
  const { choice, tokens } = useTheme();
  return <p>{`${choice.theme}:${tokens.bg0}`}</p>;
}

afterEach(() => window.localStorage.clear());

it('useTheme throws a clear error outside the provider', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => render(<Probe />)).toThrow('useTheme must be used inside <ThemeProvider>');
  spy.mockRestore();
});

it('the provider supplies the default choice and applies tokens to the root', () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  expect(screen.getByText('gruvbox:#1d2021')).toBeTruthy();
  expect(document.documentElement.style.getPropertyValue('--bg0')).toBe('#1d2021');
});
