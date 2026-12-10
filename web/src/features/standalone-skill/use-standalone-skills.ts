'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { StandaloneSkillAdoptSchema, type StandaloneSkillAdopt, type StandaloneSkillState } from 'shared/standalone-skill.dto';

export type StandaloneSkillRevision = {
  id: string;
  revision: number;
  packageSha256: string;
  packageFilename: string;
  packageBytes: number;
  packageFileCount: number;
  content: string;
  createdAt: string;
};

export type StandaloneSkill = {
  id: string;
  enterpriseId: string | null;
  enterpriseName: string;
  ownerId: string | null;
  ownerName: string | null;
  name: string;
  description: string;
  status: StandaloneSkillState;
  currentRevision: number;
  submittedRevision: number | null;
  submittedById: string | null;
  submittedByName: string | null;
  submittedAt: string | null;
  adoptedRevision: number | null;
  adoptedById: string | null;
  adoptedByName: string | null;
  adoptedAt: string | null;
  createdAt: string;
  updatedAt: string;
  revisions: StandaloneSkillRevision[];
};

export type StandaloneSkillPage = {
  items: StandaloneSkill[];
  total: number;
  page: number;
  limit: number;
};

export type StandaloneSkillRevisionPage = {
  items: Array<Omit<StandaloneSkillRevision, 'content'>>;
  total: number;
  page: number;
  limit: number;
};

export type StandaloneSkillScope = 'enterprise' | 'admin';

function basePath(scope: StandaloneSkillScope) {
  return scope === 'admin' ? '/admin/standalone-skills' : '/enterprise/standalone-skills';
}

export function useStandaloneSkills(scope: StandaloneSkillScope, query: { q?: string; status?: StandaloneSkillState; adoption?: 'PENDING' | 'ADOPTED'; page: number; limit: number }) {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.q) params.set('q', query.q);
  if (query.status) params.set('status', query.status);
  if (query.adoption) params.set('adoption', query.adoption);
  return useQuery({
    queryKey: ['standalone-skills', scope, query.q ?? '', query.status ?? '', query.adoption ?? '', query.page, query.limit],
    queryFn: () => api.get<StandaloneSkillPage>(`${basePath(scope)}?${params.toString()}`),
    placeholderData: (previous) => previous,
  });
}

export function useAdoptStandaloneSkill(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: StandaloneSkillAdopt) => api.post<StandaloneSkill & { replayed: boolean }>(
      `/enterprise/standalone-skills/${encodeURIComponent(id)}/adopt`, StandaloneSkillAdoptSchema.parse(body)),
    onSuccess: async (result) => {
      client.setQueryData(['standalone-skill', 'enterprise', id], result);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['standalone-skills'] }),
        client.invalidateQueries({ queryKey: ['standalone-skill', 'admin', id] }),
      ]);
    },
  });
}

export function useStandaloneSkill(scope: StandaloneSkillScope, id: string) {
  return useQuery({
    queryKey: ['standalone-skill', scope, id],
    queryFn: () => api.get<StandaloneSkill>(`${basePath(scope)}/${encodeURIComponent(id)}`),
    enabled: Boolean(id),
  });
}

export function useStandaloneSkillRevisions(scope: StandaloneSkillScope, id: string, page: number, limit: number) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  return useQuery({
    queryKey: ['standalone-skill-revisions', scope, id, page, limit],
    queryFn: () => api.get<StandaloneSkillRevisionPage>(`${basePath(scope)}/${encodeURIComponent(id)}/revisions?${params.toString()}`),
    enabled: Boolean(id),
    placeholderData: (previous) => previous,
  });
}

export function standaloneSkillArtifactPath(scope: StandaloneSkillScope, id: string, revision: number) {
  return `${basePath(scope)}/${encodeURIComponent(id)}/revisions/${revision}/artifact`;
}
