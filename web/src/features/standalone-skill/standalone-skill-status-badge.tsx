import { Badge } from '@/components/ui/badge';
import type { StandaloneSkillState } from 'shared/standalone-skill.dto';

export function StandaloneSkillStatusBadge({ status }: { status: StandaloneSkillState }) {
  return status === 'SUBMITTED'
    ? <Badge variant="glass-success" className="shrink-0">已提交</Badge>
    : <Badge variant="glass-info" className="shrink-0">待提交</Badge>;
}
