import { useEffect, useId, useState } from 'react';
import { describeError, isAbsolutePath } from '../../actions/common.js';
import type { UiControls } from '../../actions/registry.js';
import { PREREQUISITE } from '../../components/Disconnected.js';
import type { DesktopModel } from '../../model/model.js';
import { isMarkdownStyle, loadSettings, MARKDOWN_STYLES, saveSettings, type Settings } from '../../settings.js';

export const NOTIFICATIONS_LABEL = 'Notifications when something needs you';
export const MARKDOWN_LABEL = 'Markdown style';

export type AppSettingsProps = { home: string; model: DesktopModel; ui: UiControls };

/**
 * The app's own settings (spec §11.2, plan D5), stored in `ando.settings`: the notifications toggle (the model reads
 * it before every notification), the Markdown style of the agent's text in the session log, and the Ando home: a path, `Choose folder…`, and `Use this home`, which asks first
 * (the app reconnects), stores the home for the next launch and calls `model.setHome`. Then the CLI prerequisite.
 */
export function AppSettings({ home, model, ui }: AppSettingsProps) {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [path, setPath] = useState(home);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();

  // The home changed (a switch went through, or it resolved): the field shows it.
  useEffect(() => setPath(home), [home]);

  const update = (next: Settings): void => {
    setSettings(next);
    saveSettings(next);
  };

  const chooseFolder = async (): Promise<void> => {
    try {
      const current = path.trim();
      const picked = await ui.native.pickFolder({ title: 'Ando home', ...(isAbsolutePath(current) ? { defaultPath: current } : {}) });
      if (picked !== null) {
        setPath(picked);
        setProblem(null);
      }
    } catch (err) {
      setProblem(describeError(err));
    }
  };

  const target = path.trim();
  const relative = target !== '' && !isAbsolutePath(target);
  const canUse = target !== '' && !relative && target !== home;
  const use = (): void => {
    if (!canUse) return;
    ui.openConfirm(
      `Use ${target} as the Ando home? The app disconnects and connects to that home's supervisor.`,
      async () => {
        const next = { ...loadSettings(), home: target };
        update(next);
        await model.setHome(target);
      },
      false,
    );
  };
  const shownProblem = problem ?? (relative ? 'must be an absolute path' : null);

  return (
    <div className="form server-app">
      <div className="form-row">
        <span className="form-row__label">Notifications</span>
        <div className="form-row__field">
          <label className="toggle-field">
            <input type="checkbox" checked={settings.notifications} onChange={(e) => update({ ...loadSettings(), notifications: e.target.checked })} />
            {NOTIFICATIONS_LABEL}
          </label>
        </div>
      </div>
      <div className="form-row">
        <label className="form-row__label" htmlFor={`${id}-markdown`}>
          {MARKDOWN_LABEL}
        </label>
        <div className="form-row__field">
          <select
            id={`${id}-markdown`}
            className="field-input"
            value={settings.markdown}
            onChange={(e) => update({ ...loadSettings(), markdown: isMarkdownStyle(e.target.value) ? e.target.value : 'terminal' })}
          >
            {MARKDOWN_STYLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <div className="form-field__hint dim">How the agent's text is drawn in the session log.</div>
        </div>
      </div>
      <div className="form-row">
        <label className="form-row__label" htmlFor={`${id}-home`}>
          Ando home
        </label>
        <div className="form-row__field">
          <div className="path-field">
            <input
              id={`${id}-home`}
              className="field-input mono"
              type="text"
              spellCheck={false}
              aria-invalid={shownProblem !== null || undefined}
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setProblem(null);
              }}
            />
            <button type="button" className="btn" onClick={() => void chooseFolder()}>
              Choose folder…
            </button>
            <button type="button" className="btn" disabled={!canUse} onClick={use}>
              Use this home
            </button>
          </div>
          {shownProblem !== null && <div className="form-field__error">{shownProblem}</div>}
        </div>
      </div>
      <p className="dim server-app__prerequisite">{PREREQUISITE}</p>
    </div>
  );
}
