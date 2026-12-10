'use client';

import Link from 'next/link';
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Download, FileArchive, FileText, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CenteredSpinner, EmptyState, ErrorState } from '@/components/ui/feedback';
import { toast } from '@/components/ui/toast';
import { downloadFile } from '@/lib/api-client';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from '@/components/ui/alert-dialog';
import { standaloneSkillArtifactPath, useAdoptStandaloneSkill, useStandaloneSkill, useStandaloneSkillRevisions, type StandaloneSkillScope } from './use-standalone-skills';
import { StandaloneSkillStatusBadge } from './standalone-skill-status-badge';
import { StandaloneSkillAdoptionBadge } from './standalone-skill-adoption-badge';

const REVISION_PAGE_SIZE = 10;

export function StandaloneSkillDetailPage({ scope, id }: { scope: StandaloneSkillScope; id: string }) {
  const isAdmin = scope === 'admin';
  const skillQuery = useStandaloneSkill(scope, id);
  const adoptMutation = useAdoptStandaloneSkill(id);
  const [adoptOpen, setAdoptOpen] = useState(false);
  const [revisionPage, setRevisionPage] = useState(1);
  const [downloadingRevision, setDownloadingRevision] = useState<number | null>(null);
  const revisionsQuery = useStandaloneSkillRevisions(scope, id, revisionPage, REVISION_PAGE_SIZE);
  const skill = skillQuery.data;
  const revision = skill?.revisions[0];
  const adopted = Boolean(skill?.adoptedAt && skill?.adoptedRevision);

  const download = async (revisionNumber: number) => {
    if (downloadingRevision !== null) return;
    setDownloadingRevision(revisionNumber);
    try {
      const result = await downloadFile(standaloneSkillArtifactPath(scope, id, revisionNumber));
      toast.success('下载已开始', result.sha256 ? `SHA256：${result.sha256}` : result.filename);
    } catch (error) {
      toast.error('Skill 包下载失败', error instanceof Error ? error.message : '请稍后重试。');
    } finally {
      setDownloadingRevision(null);
    }
  };

  const listHref = `${isAdmin ? '/admin' : ''}/standalone-skills`;

  if (skillQuery.isLoading) return <CenteredSpinner label="正在加载 Skill 详情..." />;
  if (skillQuery.isError) return <div className="mx-auto max-w-5xl p-4 sm:p-6"><ErrorState title="Skill 详情加载失败" message={skillQuery.error instanceof Error ? skillQuery.error.message : '请稍后重试。'} onRetry={() => void skillQuery.refetch()} /></div>;
  if (!skill) return <EmptyState title="没有找到这个 Skill" description="它可能已被删除，或当前账号无权查看。" />;
  if (!revision) return <EmptyState title="没有可查看的版本" description="Skill 记录中暂时没有已保存的修订包。" />;

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-6 p-4 sm:p-6 lg:p-8">
      <Link href={listHref} className="inline-flex min-h-10 items-center gap-2 text-sm text-gtext-secondary hover:text-gtext-primary">
        <ArrowLeft className="h-4 w-4" />返回独立 Skill
      </Link>

      <header className="flex flex-col gap-4 border-b border-glassline pb-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-words text-2xl font-semibold text-gtext-primary">{skill.name}</h1>
            <StandaloneSkillStatusBadge status={skill.status} />
            <StandaloneSkillAdoptionBadge skill={skill} />
          </div>
          <p className="mt-2 max-w-3xl whitespace-pre-wrap break-words text-sm text-gtext-muted">{skill.description || '暂无描述'}</p>
        </div>
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
          {!isAdmin && skill.status === 'SUBMITTED' && !adopted && <Button onClick={() => { adoptMutation.reset(); setAdoptOpen(true); }}>
            <Check className="h-4 w-4" />采纳到企业
          </Button>}
          <Button variant="glass" onClick={() => void download(revision.revision)} disabled={downloadingRevision !== null}>
            {downloadingRevision === revision.revision ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            下载 Skill 包
          </Button>
        </div>
      </header>

      <dl className="grid gap-x-6 gap-y-4 border-b border-glassline pb-5 sm:grid-cols-2 lg:grid-cols-4">
        {isAdmin && <DetailMeta label="所属企业" value={skill.enterpriseName} />}
        <DetailMeta label="创建人" value={skill.ownerName || '未知'} />
        <DetailMeta label="当前修订版" value={`v${revision.revision}`} />
        <DetailMeta label="最近更新" value={formatDate(skill.updatedAt)} />
        {skill.status === 'SUBMITTED' && <>
          <DetailMeta label="提交人" value={skill.submittedByName || '未知'} />
          <DetailMeta label="提交版本" value={`v${skill.submittedRevision}`} />
          <DetailMeta label="提交时间" value={skill.submittedAt ? formatDate(skill.submittedAt) : '未记录'} />
          <DetailMeta label="使用范围" value={adopted ? '本企业成员' : '仅提交人'} />
        </>}
        {adopted && <>
          <DetailMeta label="采纳人" value={skill.adoptedByName || '未知'} />
          <DetailMeta label="企业可用版本" value={`v${skill.adoptedRevision}`} />
          <DetailMeta label="采纳时间" value={formatDate(skill.adoptedAt!)} />
        </>}
      </dl>

      <AlertDialog open={adoptOpen} onOpenChange={(open) => { if (!adoptMutation.isPending) setAdoptOpen(open); }}>
        <AlertDialogContent className="max-w-[calc(100%-2rem)] rounded-md sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>采纳到企业</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              将“{skill.name}”的 v{skill.submittedRevision} 采纳到本企业，采纳后企业成员即可使用此版本。贡献者仍为原提交人。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {adoptMutation.isError && <p role="alert" className="break-words text-sm text-gdanger">
            {adoptMutation.error instanceof Error ? adoptMutation.error.message : '采纳请求未完成，请重试。'}
          </p>}
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel disabled={adoptMutation.isPending}>取消</AlertDialogCancel>
            <Button disabled={adoptMutation.isPending || !skill.submittedRevision} onClick={() => {
              if (!skill.submittedRevision || adoptMutation.isPending) return;
              adoptMutation.mutate({ expectedRevision: skill.submittedRevision }, { onSuccess: (result) => {
                setAdoptOpen(false);
                toast.success(result.replayed ? '该版本已采纳' : '采纳成功', '本企业成员已获得此版本的使用资格。');
              } });
            }}>
              {adoptMutation.isPending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {adoptMutation.isPending ? '正在采纳...' : '确认采纳'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <section aria-label="修订记录" className="border-b border-glassline pb-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gtext-primary">修订记录</h2>
            <p className="mt-1 text-sm text-gtext-muted">每次保存都会保留一份独立压缩包。</p>
          </div>
          {revisionsQuery.data && <p className="text-xs text-gtext-muted">共 {revisionsQuery.data.total} 个版本</p>}
        </div>
        {revisionsQuery.isLoading ? <p className="py-5 text-sm text-gtext-muted">正在加载修订记录...</p> : revisionsQuery.isError ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-gdanger" role="alert">
            <span>{revisionsQuery.error instanceof Error ? revisionsQuery.error.message : '修订记录加载失败'}</span>
            <Button variant="glass" size="sm" onClick={() => void revisionsQuery.refetch()}>重试</Button>
          </div>
        ) : (
          <>
            <div className="mt-3 divide-y divide-glassline border-y border-glassline">
              {revisionsQuery.data?.items.map((item) => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gtext-primary">v{item.revision}{item.revision === skill.currentRevision ? ' · 当前版本' : ''}</p>
                    <p className="mt-1 break-words text-xs text-gtext-muted">{formatDate(item.createdAt)} · {formatBytes(item.packageBytes)} · {item.packageFileCount} 个文件</p>
                  </div>
                  <Button variant="ghost" size="sm" disabled={downloadingRevision !== null} onClick={() => void download(item.revision)}>
                    {downloadingRevision === item.revision ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                    下载此版本
                  </Button>
                </div>
              ))}
            </div>
            {revisionsQuery.data && revisionsQuery.data.total > REVISION_PAGE_SIZE && (
              <div className="mt-3 flex items-center justify-between gap-3 text-xs text-gtext-muted">
                <span>第 {revisionPage} / {Math.ceil(revisionsQuery.data.total / REVISION_PAGE_SIZE)} 页</span>
                <div className="flex gap-2">
                  <Button variant="glass" size="icon" aria-label="上一页修订记录" disabled={revisionPage <= 1 || revisionsQuery.isFetching} onClick={() => setRevisionPage((value) => value - 1)}><ChevronLeft className="h-4 w-4" /></Button>
                  <Button variant="glass" size="icon" aria-label="下一页修订记录" disabled={revisionPage >= Math.ceil(revisionsQuery.data.total / REVISION_PAGE_SIZE) || revisionsQuery.isFetching} onClick={() => setRevisionPage((value) => value + 1)}><ChevronRight className="h-4 w-4" /></Button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <section aria-label="Skill 压缩包信息">
        <h2 className="text-base font-semibold text-gtext-primary">上传包</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <PackageMeta icon={<FileArchive className="h-4 w-4" />} label="文件名" value={revision.packageFilename} />
          <PackageMeta label="包大小" value={formatBytes(revision.packageBytes)} />
          <PackageMeta label="文件数量" value={`${revision.packageFileCount} 个文件`} />
          <PackageMeta label="SHA256" value={revision.packageSha256} mono />
        </div>
      </section>

      <section aria-label="SKILL.md 预览" className="border-t border-glassline pt-5">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-gtext-muted" />
          <h2 className="text-base font-semibold text-gtext-primary">SKILL.md</h2>
        </div>
        <article className="prose prose-sm mt-4 max-w-none break-words rounded-md border border-glassline bg-glass-1 p-4 text-gtext-secondary prose-headings:text-gtext-primary prose-a:text-gbrand-text prose-code:break-all prose-pre:overflow-x-auto sm:p-6">
          <ReactMarkdown>{revision.content}</ReactMarkdown>
        </article>
      </section>
    </div>
  );
}

function DetailMeta({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="text-xs text-gtext-muted">{label}</dt><dd className="mt-1 break-words text-sm text-gtext-primary">{value}</dd></div>;
}

function PackageMeta({ icon, label, value, mono }: { icon?: React.ReactNode; label: string; value: string; mono?: boolean }) {
  return <div className="min-w-0 border-l-2 border-glassline pl-3">
    <p className="flex items-center gap-1.5 text-xs text-gtext-muted">{icon}{label}</p>
    <p className={`mt-1 break-all text-sm text-gtext-secondary ${mono ? 'font-mono text-xs' : ''}`}>{value}</p>
  </div>;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}
