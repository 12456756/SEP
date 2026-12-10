import { StandaloneSkillDetailPage } from '@/features/standalone-skill/standalone-skill-detail-page';

export default async function AdminStandaloneSkillDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StandaloneSkillDetailPage scope="admin" id={id} />;
}
