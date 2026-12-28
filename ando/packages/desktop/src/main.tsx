import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { DesktopModel } from './model/model.js';
import { browserNative } from './native/browser.js';
import { TauriNative } from './native/tauri-native.js';
import { loadSettings } from './settings.js';
import { ThemeProvider } from './theme/index.js';
import './styles/base.css';
import './styles/motion.css';
import './styles/components.css';
import './styles/forms.css';
import './styles/overview.css';
import './styles/sessions.css';
import './styles/agents.css';
import './styles/small-tabs.css';
import './styles/server.css';

async function boot(): Promise<void> {
  const root = document.getElementById('root');
  if (root === null) throw new Error('missing #root');
  const inTauri = '__TAURI_INTERNALS__' in window;
  const tauri = inTauri ? await TauriNative.create() : null;
  const native = tauri ?? browserNative();
  // The app settings (Server tab, App section): the chosen Ando home for this launch, and the notifications toggle,
  // read before every notification so a change applies at once.
  const model = new DesktopModel({ native, home: loadSettings().home ?? undefined, notifications: () => loadSettings().notifications });

  // A webview reload or close must not leave the Rust connection (and its subscriptions) open: stop the model
  // (lease, subscription, close: best effort, it may not finish) and close every transport right away.
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    void model.stop();
    tauri?.closeAll();
  };
  window.addEventListener('beforeunload', stop);
  window.addEventListener('pagehide', stop);

  createRoot(root).render(
    <StrictMode>
      <ThemeProvider>
        <App model={model} native={native} />
      </ThemeProvider>
    </StrictMode>,
  );
  void model.start();
}

/** A boot failure (no #root, a Rust command missing) is one line in the window, not a blank page. */
function showBootError(err: unknown): void {
  const line = document.createElement('p');
  line.className = 'boot-error';
  line.textContent = `ando could not start: ${err instanceof Error ? err.message : String(err)}`;
  (document.getElementById('root') ?? document.body).replaceChildren(line);
}

boot().catch(showBootError);
