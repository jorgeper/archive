import { connected, str } from './common.js';
import type { Action, ActionContext } from './registry.js';

/** The selected skill's name on the Skills tab, while connected. */
const skill = (ctx: ActionContext): string | undefined =>
  ctx.tab === 'skills' && connected(ctx) ? ctx.snapshot.skills.find((s) => s.name === ctx.selected)?.name : undefined;

export const SKILL_ACTIONS: readonly Action[] = [
  // First in the menu: the detail pane takes the keyboard.
  { id: 'skills.open', label: 'Open', group: 'skill', applies: (ctx) => skill(ctx) !== undefined, run: async (ctx) => ctx.ui.focusDetail() },
  {
    id: 'skills.add',
    label: 'Add skill',
    group: 'skill',
    accelerator: 'A',
    bar: 1,
    applies: (ctx) => ctx.tab === 'skills' && connected(ctx),
    form: {
      title: 'Add skill',
      submit: 'Add skill',
      fields: [
        { key: 'name', label: 'name', kind: 'text', required: true },
        { key: 'path', label: 'path', kind: 'path', mustExist: true, placeholder: 'directory with a SKILL.md' },
        { key: 'replace', label: 'replace', kind: 'confirm', initial: false },
      ],
    },
    run: async (ctx, values = {}) => {
      const name = str(values['name']).trim();
      await ctx.model.request('skill.add', { name, path: str(values['path']), replace: values['replace'] === true });
      ctx.ui.toast('ok', `added skill ${name}`);
    },
  },
  {
    id: 'skills.remove',
    label: 'Remove skill',
    group: 'skill',
    accelerator: 'D',
    danger: true,
    bar: 2,
    applies: (ctx) => skill(ctx) !== undefined,
    confirm: (ctx) => `Remove skill ${skill(ctx) ?? ''}?`,
    run: async (ctx) => {
      const name = skill(ctx);
      if (name !== undefined) await ctx.model.removeSkill(name);
    },
  },
];
