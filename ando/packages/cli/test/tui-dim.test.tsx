import { render } from 'ink-testing-library';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { MENU_HINT } from './helpers/tui-frame.js';

// Force colour before Ink and chalk load (vitest's worker is not a TTY): the dim SGR is what this file checks.
// Vitest isolates test files, so this does not reach the other files.
const previousForceColor = vi.hoisted(() => {
  const before = process.env.FORCE_COLOR;
  process.env.FORCE_COLOR = '3';
  return before;
});
// Restored after the file, as tui-ribbon does.
afterAll(() => {
  if (previousForceColor === undefined) delete process.env.FORCE_COLOR;
  else process.env.FORCE_COLOR = previousForceColor;
});

const WAIT = { timeout: 5000, interval: 20 };
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const DIM = '\u001b[2m';
type Screen = { lastFrame: () => string | undefined };
const raw = (app: Screen): string => app.lastFrame() ?? '';
const plain = (app: Screen): string => raw(app).replace(ANSI, '');
/** The raw (coloured) frame line whose text matches `re`. */
const line = (app: Screen, re: RegExp): string => raw(app).split('\n').find((l) => re.test(l.replace(ANSI, ''))) ?? '';

describe('the body behind the action menu', () => {
  let h: Harness;
  let model: TuiModel;
  let unmount: (() => void) | undefined;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(async () => {
    unmount?.();
    await model?.stop();
    await h.close();
  });

  it('the detail pane content is dimmed while the menu is open, and not before or after', async () => {
    model = new TuiModel({ home: h.home, autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000 });
    await model.start();
    const app = render(<TuiApp model={model} color columns={100} rows={30} onExit={() => {}} env={{}} />);
    unmount = app.unmount;
    app.stdin.write('6');
    await vi.waitFor(() => expect(plain(app)).toMatch(/pid\s+\d+/), WAIT);
    // The control: the line is coloured (the key is cyan) but not dim.
    expect(line(app, /pid\s+\d+/)).toMatch(/\u001b\[/);
    expect(line(app, /pid\s+\d+/)).not.toContain(DIM);
    app.stdin.write('\r');
    await vi.waitFor(() => expect(plain(app)).toContain(MENU_HINT), WAIT);
    expect(line(app, /pid\s+\d+/)).toContain(DIM);
    expect(line(app, /version\s+test/)).toContain(DIM);
    app.stdin.write('\u001b');
    await vi.waitFor(() => expect(plain(app)).not.toContain(MENU_HINT), WAIT);
    expect(line(app, /pid\s+\d+/)).not.toContain(DIM);
  });
});
