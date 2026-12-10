'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, FileArchive, Search } from 'lucide-react';
import type { StandaloneSkillState } from 'shared/standalone-skill.dto';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CenteredSpinner, EmptyState, ErrorState } from '@/components/ui/feedback';
import { useStandaloneSkills, type StandaloneSkillScope } from './use-standalone-skills';
import { StandaloneSkillStatusBadge } from './standalone-skill-status-badge';
import { StandaloneSkillAdoptionBadge } from './standalone-skill-adoption-badge';

const PAGE_SIZE = 20;

export function StandaloneSkillListPage({ scope }: { scope: StandaloneSkillScope }) {
  const isAdmin = scope === 'admin';
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<StandaloneSkillState | ''>('');
  const [adoption, setAdoption] = useState<'PENDING' | 'ADOPTED' | ''>('');
  const skills = useStandaloneSkills(scope, { q: query || undefined, status: status || undefined, adoption: adoption || undefined, page, limit: PAGE_SIZE });
  const total = skills.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      setQuery((current) => current === next ? current : next);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-glassline pb-5">
        <div>
          <p className="text-xs font-semibold uppercase text-gbrand-text">Skill Library</p>
          <h1 className="mt-1 text-2xl font-semibold text-gtext-primary">独立 Skill</h1>
          <p className="mt-1 text-sm text-gtext-muted">
            {isAdmin ? '查看各企业保存并上传的平台 Skill。' : '查看本企业已保存并上传的 Skill。'}
          </p>
        </div>
        {skills.data && <p className="text-sm text-gtext-muted">共 {total} 个</p>}
      </header>

      <section aria-label="搜索 Skill" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gtext-muted" />
          <Input
            aria-label="搜索 Skill 名称、描述或创建人"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索名称、描述或创建人"
            maxLength={200}
            className="pl-9"
          />
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm text-gtext-secondary">
          状态
          <select aria-label="Skill 状态" value={status} onChange={(event) => {
            setStatus(event.target.value as StandaloneSkillState | '');
            setPage(1);
          }} className="h-10 rounded-md border border-glassline bg-glass-1 px-3 text-gtext-primary">
            <option value="">全部状态</option>
            <option value="SAVED_NOT_SUBMITTED">待提交</option>
            <option value="SUBMITTED">已提交</option>
          </select>
        </label>
        <label className="flex shrink-0 items-center gap-2 text-sm text-gtext-secondary">
          采纳
          <select aria-label="Skill 采纳情况" value={adoption} onChange={(event) => {
            setAdoption(event.target.value as 'PENDING' | 'ADOPTED' | '');
            setPage(1);
          }} className="h-10 rounded-md border border-glassline bg-glass-1 px-3 text-gtext-primary">
            <option value="">全部</option>
            <option value="PENDING">待采纳</option>
            <option value="ADOPTED">已采纳</option>
          </select>
        </label>
        {(query || status || adoption) && <Button variant="ghost" onClick={() => { setSearch(''); setStatus(''); setAdoption(''); setPage(1); }}>清除筛选</Button>}
      </section>

      {skills.isLoading ? <CenteredSpinner label="正在加载 Skill..." /> : skills.isError ? (
        <ErrorState
          title="Skill 列表加载失败"
          message={skills.error instanceof Error ? skills.error.message : '请稍后重试。'}
          onRetry={() => void skills.refetch()}
        />
      ) : total === 0 ? (
        <EmptyState
          icon={<FileArchive className="h-9 w-9" />}
          title={query || status || adoption ? '没有匹配的 Skill' : '还没有已保存的 Skill'}
          description={query || status || adoption ? '当前筛选条件下没有 Skill。' : '客户端上传并保存 Skill 后，会显示在这里。'}
          action={query || status || adoption ? { label: '清除筛选', onClick: () => { setSearch(''); setStatus(''); setAdoption(''); setPage(1); }, variant: 'outline' } : undefined}
        />
      ) : (
        <>
          <div className="overflow-hidden rounded-md border border-glassline">
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[1050px] table-fixed text-left text-sm">
                <caption className="sr-only">已保存的独立 Skill 列表</caption>
                <thead className="border-b border-glassline bg-glass-1 text-xs text-gtext-muted">
                  <tr>
                    <th className="px-4 py-3 font-medium">Skill</th>
                    {isAdmin && <th className="w-[180px] px-4 py-3 font-medium">所属企业</th>}
                    <th className="w-[160px] px-4 py-3 font-medium">创建人</th>
                    <th className="w-[72px] whitespace-nowrap px-4 py-3 font-medium">版本</th>
                    <th className="w-28 px-4 py-3 font-medium">状态</th>
                    <th className="w-[184px] px-4 py-3 font-medium">最近更新</th>
                    <th className="w-[104px] px-4 py-3 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-glassline">
                  {skills.data?.items.map((skill) => (
                    <tr key={skill.id} className="text-gtext-secondary hover:bg-glass-1">
                      <td className="max-w-[360px] px-4 py-4">
                        <p className="break-words font-medium text-gtext-primary">{skill.name}</p>
                        <p className="mt-1 line-clamp-2 text-xs text-gtext-muted">{skill.description || '暂无描述'}</p>
                      </td>
                      {isAdmin && <td className="max-w-[200px] break-words px-4 py-4">{skill.enterpriseName}</td>}
                      <td className="break-words px-4 py-4">{skill.ownerName || '未知'}</td>
                      <td className="whitespace-nowrap px-4 py-4">v{skill.currentRevision}</td>
                      <td className="px-4 py-4"><div className="flex flex-wrap gap-1.5"><StandaloneSkillStatusBadge status={skill.status} /><StandaloneSkillAdoptionBadge skill={skill} /></div></td>
                      <td className="whitespace-nowrap px-4 py-4">{formatDate(skill.updatedAt)}</td>
                      <td className="px-4 py-4 text-right">
                        <Link className="whitespace-nowrap font-medium text-gbrand-text hover:underline" href={`${isAdmin ? '/admin' : ''}/standalone-skills/${encodeURIComponent(skill.id)}`}>
                          查看详情
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="divide-y divide-glassline md:hidden">
              {skills.data?.items.map((skill) => (
                <article key={skill.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="break-words font-medium text-gtext-primary">{skill.name}</h2>
                      <p className="mt-1 line-clamp-2 text-sm text-gtext-muted">{skill.description || '暂无描述'}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5"><StandaloneSkillStatusBadge status={skill.status} /><StandaloneSkillAdoptionBadge skill={skill} /></div>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs text-gtext-muted">
                    {isAdmin && <Meta label="所属企业" value={skill.enterpriseName} />}
                    <Meta label="创建人" value={skill.ownerName || '未知'} />
                    <Meta label="版本" value={`v${skill.currentRevision}`} />
                    <Meta label="最近更新" value={formatDate(skill.updatedAt)} />
                  </dl>
                  <Link className="inline-flex min-h-10 items-center font-medium text-gbrand-text" href={`${isAdmin ? '/admin' : ''}/standalone-skills/${encodeURIComponent(skill.id)}`}>
                    查看详情
                  </Link>
                </article>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 text-sm text-gtext-muted">
            <span>共 {total} 个 · 第 {page} / {totalPages} 页</span>
            <div className="flex gap-2">
              <Button variant="glass" size="icon" aria-label="上一页" disabled={page <= 1 || skills.isFetching} onClick={() => setPage((value) => value - 1)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button variant="glass" size="icon" aria-label="下一页" disabled={page >= totalPages || skills.isFetching} onClick={() => setPage((value) => value + 1)}>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt>{label}</dt><dd className="mt-0.5 break-words text-gtext-secondary">{value}</dd></div>;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}
