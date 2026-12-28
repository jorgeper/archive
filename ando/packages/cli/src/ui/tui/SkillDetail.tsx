import type { AgentRecord, SkillRecord } from '@ando/protocol';
import { keyValues, list } from '../format.js';
import { makeTheme } from '../theme.js';
import { DetailLines } from './DetailLines.js';

export type SkillDetailProps = { skill: SkillRecord; agents: AgentRecord[]; color: boolean };

/** The Skills tab detail: `skill.show` plus the agents that reference it (computed from their definitions). */
export function SkillDetail({ skill, agents, color }: SkillDetailProps) {
  const t = makeTheme(color);
  const refs = agents.filter((a) => a.definition.skills.includes(skill.name)).map((a) => a.definition.name);
  const pairs: Array<[string, string]> = [
    ['name', skill.name],
    ['description', skill.description === '' ? t.dim('none') : skill.description],
    ['path', skill.path],
    ['sha', skill.sha256],
    ['agents', list(refs, t.dim('none'))],
    ['files', skill.files.length === 0 ? t.dim('none') : ''],
  ];
  return <DetailLines lines={[...keyValues(t, pairs).split('\n'), ...skill.files.map((f) => `  ${f}`)]} />;
}
