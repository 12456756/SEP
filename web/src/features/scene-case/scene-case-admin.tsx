'use client';

import { Eye, EyeOff, Pencil, Play, Plus, Save, Trash2, Upload } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { SceneCaseDraftSchema, type SceneCaseDraft } from 'shared/scene-case.dto';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useConfirmDialog } from '@/components/ui/use-confirm-dialog';
import { useAdminSceneCases, useSceneAsset, useSceneCaseActions, useSceneUpload, type SceneAsset, type SceneCaseRow } from './use-scene-cases';

const blank: SceneCaseDraft = { title: '', category: '', description: '', sortOrder: 0, videoId: null, coverId: null };
type Limits = { videoBytes: number; coverBytes: number };
function message(error: unknown) { return error instanceof Error ? error.message : '操作失败，请重试'; }

function DraftForm({ row, categories, limits, onClose }: {
  row?: SceneCaseRow; categories: string[]; limits: Limits; onClose: () => void;
}) {
  const [draft, setDraft] = useState<SceneCaseDraft>(() => row ?
    { title: row.title, category: row.category, description: row.description, sortOrder: row.sortOrder, videoId: row.videoId, coverId: row.coverId } : blank);
  const [video, setVideo] = useState(row?.video ?? null);
  const [cover, setCover] = useState(row?.cover ?? null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ kind: 'video' | 'cover'; percent: number }>();
  const [preview, setPreview] = useState<{ url: string; kind: 'video' | 'cover' }>();
  const actions = useSceneCaseActions();
  const upload = useSceneUpload();
  const videoQuery = useSceneAsset(video);
  const coverQuery = useSceneAsset(cover);
  const currentVideo = videoQuery.data ?? video;
  const currentCover = coverQuery.data ?? cover;
  const busy = upload.isPending || actions.save.isPending || actions.preview.isPending;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function add(kind: 'video' | 'cover', file?: File) {
    if (!file) return;
    setError('');
    const limit = kind === 'video' ? limits.videoBytes : limits.coverBytes;
    if (file.size > limit) { setError(`文件不能超过 ${limit / 1024 ** 2} MiB`); return; }
    setPreview(undefined);
    setProgress({ kind, percent: 0 });
    try {
      const asset = await upload.mutateAsync({ kind, file, onProgress: percent => setProgress({ kind, percent }) });
      (kind === 'video' ? setVideo : setCover)(asset);
    } catch (e) { setError(message(e)); }
    finally { setProgress(undefined); }
  }

  async function show(id: string, kind: 'video' | 'cover') {
    setError('');
    try {
      const result = await actions.preview.mutateAsync({ id, kind });
      setPreview({ url: URL.createObjectURL(result.blob), kind });
    } catch (e) { setError(message(e)); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setError('');
    const parsed = SceneCaseDraftSchema.safeParse({
      ...draft, videoId: currentVideo?.status === 'READY' ? currentVideo.id : null,
      coverId: currentCover?.status === 'READY' ? currentCover.id : null,
    });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    try { await actions.save.mutateAsync({ row, data: parsed.data }); onClose(); }
    catch (e) { setError(message(e)); }
  }

  const change = (key: 'title' | 'category' | 'description' | 'sortOrder', value: string | number) => setDraft(old => ({ ...old, [key]: value }));
  const status = (asset: SceneAsset | null) => asset?.status === 'PROCESSING' ? '处理中…' : asset?.status === 'READY' ? '已就绪' :
    asset?.status === 'FAILED' ? (asset.error ?? '处理失败') : '未上传';
  const pending = [currentVideo, currentCover].some(item => item && item.status !== 'READY');
  function fields(kind: 'video' | 'cover', asset: SceneAsset | null, maxBytes: number) {
    const label = kind === 'video' ? '视频' : '自定义封面';
    return <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={`scene-${kind}`} className="text-sm font-medium">{label} <span className="font-normal text-fg-muted">≤ {maxBytes / 1024 ** 2} MiB</span></label>
        <span className={`text-xs ${asset?.status === 'FAILED' ? 'text-danger' : 'text-fg-muted'}`} role="status">{status(asset)}</span>
      </div>
      <Input id={`scene-${kind}`} type="file" disabled={busy} accept={kind === 'video' ? '.mp4,video/mp4' : 'image/jpeg,image/png,image/webp'}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void add(kind, file); }} />
      {progress?.kind === kind && <progress className="h-2 w-full" aria-label={`${label}上传进度`} value={progress.percent} max={100} />}
      <div className="flex flex-wrap items-center gap-2">
        {asset?.status === 'READY' && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void show(asset.id, kind)}>
          {kind === 'video' ? <Play size={14} /> : <Eye size={14} />}预览{label}
        </Button>}
        {asset && asset.status !== 'PROCESSING' && <Button type="button" size="sm" variant="ghost" disabled={busy}
          onClick={() => { (kind === 'video' ? setVideo : setCover)(kind === 'video' ? row?.video ?? null : null); setPreview(undefined); }}>
          {kind === 'video' ? '撤销换片' : '使用第一帧'}
        </Button>}
        {kind === 'cover' && !asset && currentVideo?.status === 'READY' && <Button type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => void show(currentVideo.id, 'cover')}><Eye size={14} />预览第一帧</Button>}
      </div>
    </div>;
  }

  return <form className="space-y-4" onSubmit={save}>
    <div className="space-y-1"><label htmlFor="scene-title" className="text-sm font-medium">标题</label>
      <Input id="scene-title" value={draft.title} maxLength={100} required onChange={e => change('title', e.target.value)} /></div>
    <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
      <div className="space-y-1"><label htmlFor="scene-category" className="text-sm font-medium">类别</label>
        <Input id="scene-category" list="scene-categories" value={draft.category} maxLength={50} required onChange={e => change('category', e.target.value)} />
        <datalist id="scene-categories">{categories.map(name => <option key={name} value={name} />)}</datalist></div>
      <div className="space-y-1"><label htmlFor="scene-order" className="text-sm font-medium">排序</label>
        <Input id="scene-order" type="number" min={0} max={999999} value={draft.sortOrder} onChange={e => change('sortOrder', Number(e.target.value))} /></div>
    </div>
    <div className="space-y-1"><label htmlFor="scene-description" className="text-sm font-medium">简介</label>
      <Textarea id="scene-description" rows={2} value={draft.description} maxLength={300} required onChange={e => change('description', e.target.value)} /></div>
    {fields('video', currentVideo, limits.videoBytes)}
    {fields('cover', currentCover, limits.coverBytes)}
    {preview && (preview.kind === 'video' ? <video className="max-h-52 w-full rounded bg-black" src={preview.url} controls playsInline /> :
      // eslint-disable-next-line @next/next/no-img-element
      <img className="mx-auto max-h-52 rounded object-contain" src={preview.url} alt="案例封面预览" />)}
    {(videoQuery.error || coverQuery.error) && <p role="alert" className="text-sm text-danger">无法读取处理状态，正在重试。</p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={onClose}>取消</Button>
      <Button type="submit" disabled={busy || pending}><Save size={16} />保存草稿</Button>
    </div>
  </form>;
}

export function SceneCaseAdmin() {
  const query = useAdminSceneCases();
  const { change } = useSceneCaseActions();
  const { confirm, dialog } = useConfirmDialog();
  const [edit, setEdit] = useState<SceneCaseRow | 'new' | null>(null);
  const [error, setError] = useState('');
  async function perform(row: SceneCaseRow, action: 'publish' | 'unpublish' | 'delete') {
    const label = { publish: '发布', unpublish: '下架', delete: '删除' }[action];
    if (!await confirm({ title: `${label}案例`, description: `确认${label}「${row.title}」？`, confirmText: label, variant: action === 'delete' ? 'danger' : 'default' })) return;
    setError('');
    try { await change.mutateAsync({ row, action }); } catch (e) { setError(message(e)); }
  }
  return <div className="space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">场景案例</h1>
      <Button disabled={!query.data} onClick={() => setEdit('new')}><Plus size={17} />新增案例</Button>
    </header>
    {query.isPending && <p role="status" className="text-sm text-fg-muted">正在加载…</p>}
    {query.isError && <p role="alert" className="text-sm text-danger">{message(query.error)} <button className="underline" onClick={() => void query.refetch()}>重试</button></p>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {query.data?.cases.length === 0 && <p className="border-t border-border py-12 text-center text-sm text-fg-muted">暂无案例</p>}
    {query.data?.cases.map(row => <article key={row.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4">
      <div className="min-w-0 flex-1">
        <p className="break-words font-medium">{row.title}</p>
        <p className="mt-1 break-words text-sm text-fg-muted">{row.category} · 排序 {row.sortOrder} · {row.publishedAt ? '已发布' : '未发布'}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setEdit(row)}><Pencil size={14} />编辑</Button>
        <Button size="sm" variant="outline" disabled={change.isPending || !row.videoId} onClick={() => void perform(row, 'publish')}><Upload size={14} />{row.publishedAt ? '发布更新' : '发布'}</Button>
        {row.publishedAt ? <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => void perform(row, 'unpublish')}><EyeOff size={14} />下架</Button> :
          <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => void perform(row, 'delete')}><Trash2 size={14} />删除</Button>}
      </div>
    </article>)}
    <Dialog open={!!edit} onOpenChange={open => { if (!open) setEdit(null); }}>
      {edit && query.data && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>{edit === 'new' ? '新增案例' : '编辑案例'}</DialogTitle>
        <DialogDescription>{edit !== 'new' && edit.publishedAt ? '草稿保存后，已发布内容保持不变。' : '设置案例内容、视频和封面。'}</DialogDescription>
        <DraftForm key={edit === 'new' ? 'new' : edit.id} row={edit === 'new' ? undefined : edit} categories={query.data.categories} limits={query.data.limits} onClose={() => setEdit(null)} />
      </DialogContent>}
    </Dialog>
    {dialog}
  </div>;
}
