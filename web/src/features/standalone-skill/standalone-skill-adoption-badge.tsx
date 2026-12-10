import type { StandaloneSkill } from './use-standalone-skills';

export function StandaloneSkillAdoptionBadge({ skill }: { skill: Pick<StandaloneSkill, 'status' | 'adoptedAt' | 'adoptedRevision'> }) {
  if (skill.status !== 'SUBMITTED') return null;
  const adopted = Boolean(skill.adoptedAt && skill.adoptedRevision);
  return <span className={`inline-flex shrink-0 rounded border px-2 py-0.5 text-xs ${adopted
    ? 'border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400'
    : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'}`}>
    {adopted ? '已采纳' : '待采纳'}
  </span>;
}
