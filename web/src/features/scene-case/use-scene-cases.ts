'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SceneCaseDraft } from 'shared/scene-case.dto';
import { api, ApiError, downloadBlob, tryRefresh } from '@/lib/api-client';
import { authAccessor } from '@/lib/auth-store';

const admin = '/admin/scene-cases';
export type SceneAsset = { id: string; status: 'PROCESSING' | 'READY' | 'FAILED'; error: string | null; duration: number | null };
export type SceneCaseRow = SceneCaseDraft & { id: string; revision: number; publishedAt: string | null; video: SceneAsset | null; cover: SceneAsset | null };
export type PublicSceneCase = Omit<SceneCaseDraft, 'videoId' | 'coverId'> & { id: string; duration: number | null; videoUrl: string; coverUrl: string };
type AdminCases = { cases: SceneCaseRow[]; categories: string[]; limits: { videoBytes: number; coverBytes: number } };
const adminKey = ['scene-cases', 'admin'];

export function usePublicSceneCases() {
  return useQuery({
    queryKey: ['scene-cases', 'public'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/api/scene-cases', { signal, cache: 'no-store' });
      if (!res.ok) throw new Error('案例加载失败');
      return res.json() as Promise<PublicSceneCase[]>;
    },
  });
}

export function useAdminSceneCases() {
  return useQuery({ queryKey: adminKey, queryFn: () => api.get<AdminCases>(admin) });
}

export function useSceneAsset(asset: SceneAsset | null) {
  return useQuery({
    queryKey: ['scene-cases', 'asset', asset?.id],
    queryFn: () => api.get<SceneAsset>(`${admin}/assets/${asset!.id}`),
    enabled: asset?.status === 'PROCESSING',
    refetchInterval: query => !query.state.data || query.state.data.status === 'PROCESSING' ? 2000 : false,
  });
}

async function uploadFile(kind: 'video' | 'cover', file: File, onProgress: (percent: number) => void, retry = true): Promise<SceneAsset> {
  const asset = await new Promise<SceneAsset>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${admin}/assets?kind=${kind}`);
    xhr.timeout = 320_000;
    xhr.setRequestHeader('Content-Type', kind === 'video' ? 'video/mp4' : file.type || 'application/octet-stream');
    const token = authAccessor.getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress(Math.round(event.loaded * 100 / event.total)); };
    xhr.onload = () => {
      let response;
      try { response = JSON.parse(xhr.responseText); } catch { response = null; }
      if (xhr.status === 201 && response?.id) resolve(response);
      else reject(new ApiError(xhr.status, typeof response?.message === 'string' ? response.message :
        xhr.status === 413 ? '文件超过上传上限' : `上传失败（${xhr.status}）`, response));
    };
    xhr.onerror = () => reject(new Error('上传连接中断，请重试'));
    xhr.ontimeout = () => reject(new Error('上传超时，请重试'));
    xhr.send(file);
  }).catch(async error => {
    if (retry && error instanceof ApiError && error.status === 401 && await tryRefresh()) return uploadFile(kind, file, onProgress, false);
    throw error;
  });
  return asset;
}

export function useSceneUpload() {
  return useMutation({ mutationFn: (input: { kind: 'video' | 'cover'; file: File; onProgress: (percent: number) => void }) =>
    uploadFile(input.kind, input.file, input.onProgress) });
}

export function useSceneCaseActions() {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: ['scene-cases'] });
  const save = useMutation({ mutationFn: (input: { data: SceneCaseDraft; row?: SceneCaseRow }) =>
    input.row ? api.patch<SceneCaseRow>(`${admin}/${input.row.id}`, { ...input.data, revision: input.row.revision }) :
      api.post<SceneCaseRow>(admin, input.data), onSuccess });
  const change = useMutation({ mutationFn: ({ row, action }: { row: SceneCaseRow; action: 'publish' | 'unpublish' | 'delete' }) =>
    action === 'delete' ? api.delete(`${admin}/${row.id}?revision=${row.revision}`) :
      api.post(`${admin}/${row.id}/${action}`, { revision: row.revision }), onSuccess });
  const preview = useMutation({ mutationFn: ({ id, kind }: { id: string; kind: 'video' | 'cover' }) =>
    downloadBlob(`${admin}/assets/${id}/${kind}`) });
  return { save, change, preview };
}
