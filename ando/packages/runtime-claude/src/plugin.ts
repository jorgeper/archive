import fs from 'node:fs';
import path from 'node:path';
import { type PreparedSession, removeTree } from '@ando/core';

/** Path of the per-session plugin directory that `writeSessionPlugin` creates. */
export const sessionPluginDir = (sessionDir: string): string => path.join(sessionDir, 'plugin');

/** Kebab-case plugin name for a session (`ses_abc` -> `ando-ses-abc`); Claude rejects non-kebab names, dropping every skill. */
export const pluginName = (sessionId: string): string => `ando-${sessionId.replaceAll('_', '-')}`;

/**
 * Builds `<session_dir>/plugin` as a local Claude plugin exposing the session's pinned skills:
 * `.claude-plugin/plugin.json` plus `skills/<name>` linked (or, if symlinks fail, copied) from
 * `<session_dir>/<skill.dir>`. Idempotent. Returns the plugin dir, or null when there are no skills.
 */
export function writeSessionPlugin(prep: PreparedSession): string | null {
  const { skills } = prep.snapshot;
  if (skills.length === 0) return null;
  const pluginDir = sessionPluginDir(prep.session_dir);
  const manifestDir = path.join(pluginDir, '.claude-plugin');
  const skillsDir = path.join(pluginDir, 'skills');
  fs.mkdirSync(manifestDir, { recursive: true });
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(manifestDir, 'plugin.json'), `${JSON.stringify({ name: pluginName(prep.session.id) }, null, 2)}\n`);
  for (const skill of skills) {
    const source = path.join(prep.session_dir, skill.dir);
    const target = path.join(skillsDir, skill.name);
    // Neither call follows symlinks, so a previous link goes without touching its target; a previous
    // copied (read-only) tree is unlocked and removed.
    removeTree(target);
    try {
      fs.symlinkSync(path.relative(skillsDir, source), target, 'dir');
    } catch {
      fs.cpSync(source, target, { recursive: true });
    }
  }
  return pluginDir;
}
