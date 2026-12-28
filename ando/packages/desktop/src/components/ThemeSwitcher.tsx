import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { applyTheme, resolveVariant, THEMES, useTheme, type ThemeChoice, type ThemeTokens } from '../theme/index.js';
import { cls } from './cls.js';

const VARIANTS = [
  { variant: 'dark', label: 'Dark' },
  { variant: 'light', label: 'Light' },
  { variant: 'system', label: 'System' },
] as const;

const systemDark = (): boolean => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;

function tokensOf(c: ThemeChoice): ThemeTokens {
  const theme = THEMES.find((t) => t.id === c.theme) ?? THEMES[0]!;
  return theme[resolveVariant(c, systemDark())];
}

/**
 * The ◐ button and its popover: the ten themes × Dark / Light / System. Hovering an option previews it on the
 * document root; leaving the popover (or closing it) puts the chosen theme back; a click chooses it (persisted as
 * `ando.theme` by the provider) and closes. Esc closes through the shell (`ui.back`).
 */
export function ThemeSwitcher({ open, onOpen, onClose }: { open: boolean; onOpen(): void; onClose(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="theme-switcher">
      <button
        ref={button}
        type="button"
        className={cls('topbar__button', open && 'is-on')}
        aria-label="Theme"
        aria-expanded={open}
        tabIndex={-1}
        onClick={() => (open ? onClose() : onOpen())}
      >
        ◐
      </button>
      {open && <Popover anchor={button} onClose={onClose} />}
    </span>
  );
}

function Popover({ anchor, onClose }: { anchor: RefObject<HTMLButtonElement | null>; onClose(): void }) {
  const { choice, tokens, setChoice } = useTheme();
  const root = useRef<HTMLDivElement>(null);
  const chosen = useRef(tokens);
  chosen.current = tokens;
  const restore = (): void => applyTheme(chosen.current, document.documentElement);

  // Closing puts the chosen tokens back (a layout cleanup: it runs before the provider applies a new choice).
  useLayoutEffect(() => restore, []);

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node;
      if (root.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [anchor, onClose]);

  return (
    <div ref={root} className="popover theme-popover" role="dialog" aria-label="Theme" onMouseLeave={restore}>
      <table>
        <tbody>
          {THEMES.map((t) => (
            <tr key={t.id}>
              <td className="theme-popover__name">{t.name}</td>
              {VARIANTS.map(({ variant, label }) => {
                const c: ThemeChoice = { theme: t.id, variant };
                const on = choice.theme === t.id && choice.variant === variant;
                return (
                  <td key={variant}>
                    <button
                      type="button"
                      className={cls('chip', on && 'chip--on')}
                      aria-label={`${t.name} ${label}`}
                      aria-pressed={on}
                      onMouseEnter={() => applyTheme(tokensOf(c), document.documentElement)}
                      onFocus={() => applyTheme(tokensOf(c), document.documentElement)}
                      onClick={() => {
                        setChoice(c);
                        onClose();
                      }}
                    >
                      {label}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
