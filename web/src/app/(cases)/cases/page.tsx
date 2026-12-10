import type { Metadata } from 'next';
import { SceneCaseGallery } from '@/features/scene-case/scene-case-gallery';

export const metadata: Metadata = { title: '场景案例 · 元机AI', description: '元机AI硅基员工的实际工作案例。' };

export default function CasesPage() { return <SceneCaseGallery />; }
