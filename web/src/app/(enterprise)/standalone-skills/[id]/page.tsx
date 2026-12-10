import { StandaloneSkillDetailPage } from '@/features/standalone-skill/standalone-skill-detail-page';

export default async function EnterpriseStandaloneSkillDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StandaloneSkillDetailPage scope="enterprise" id={id} />;
}
