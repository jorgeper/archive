import type { SkillRecord } from '@ando/protocol';
import { connected, invalid, isAbsolutePath, str } from './common.js';
import type { Action, ActionContext } from './registry.js';

/** The selected skill on the Skills tab, while connected. */
const skillOf = (ctx: ActionContext): SkillRecord | undefined =>
  ctx.tab === 'skills' && connected(ctx) ? ctx.snapshot.skills.find((s) => s.name === ctx.selected) : undefined;
const hasSkill = (ctx: ActionContext): boolean => skillOf(ctx) !== undefined;

const onSkill =
  (f: (ctx: ActionContext, s: SkillRecord) => Promise<void> | void) =>
  async (ctx: ActionContext): Promise<void> => {
    const s = skillOf(ctx);
    if (s !== undefined) await f(ctx, s);
  };

const REVEAL: Record<'macos' | 'windows' | 'linux', string> = { macos: 'Show in Finder', windows: 'Show in Explorer', linux: 'Show in file manager' };

export const SKILL_ACTIONS: readonly Action[] = [
  { id: 'skills.open', label: 'Open', group: 'skill', key: 'Enter', section: 1, applies: hasSkill, run: onSkill((ctx, s) => ctx.ui.goTo('skills', s.name)) },
  {
    id: 'skills.add',
    label: 'Add skill',
    group: 'skill',
    key: 'Mod+N',
    strip: 0,
    applies: (ctx) => ctx.tab === 'skills' && connected(ctx),
    form: {
      title: 'Add skill',
      submit: 'Add skill',
      fields: [
        { kind: 'text', key: 'name', label: 'Name', required: true },
        { kind: 'path', key: 'path', label: 'Folder', pick: 'folder', hint: 'A folder with a SKILL.md.' },
        { kind: 'toggle', key: 'replace', label: 'Replace a skill of the same name', initial: false },
      ],
    },
    run: async (ctx, values = {}) => {
      const name = str(values['name']).trim();
      const path = str(values['path']).trim();
      if (name === '') throw invalid('name is required');
      if (!isAbsolutePath(path)) throw invalid('choose the skill folder');
      await ctx.model.request('skill.add', { name, path, replace: values['replace'] === true });
      ctx.ui.toast('ok', `added skill ${name}`);
    },
  },
  {
    id: 'skills.remove',
    label: 'Remove skill…',
    group: 'skill',
    danger: true,
    strip: 1,
    section: 3,
    applies: hasSkill,
    confirm: (ctx) => `Remove skill ${skillOf(ctx)?.name ?? ''}?`,
    // A skill an agent references is refused (`E_REFERENCED`); the model toasts the supervisor's reason.
    run: onSkill((ctx, s) => ctx.model.removeSkill(s.name)),
  },
  {
    id: 'skills.reveal',
    label: (ctx) => REVEAL[ctx.ui.native.platform()],
    group: 'skill',
    section: 2,
    applies: hasSkill,
    run: onSkill((ctx, s) => ctx.ui.native.openPath(s.path)),
  },
];
