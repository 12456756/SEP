import { ConflictException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { SceneCaseMetadataSchema, type SceneCaseDraft } from 'shared';
import { PrismaService } from '../../prisma/prisma.service';
import { SceneCaseFilesService } from './scene-case-files.service';
import { SceneCaseQueueService } from './scene-case-queue.service';

const assetSelect = { id: true, status: true, error: true, bytes: true, duration: true } as const;
const include = { video: { select: assetSelect }, cover: { select: assetSelect } } as const;

@Injectable()
export class SceneCaseService {
  constructor(private readonly prisma: PrismaService, private readonly files: SceneCaseFilesService,
    private readonly queue: SceneCaseQueueService) {}

  async publicList() {
    const rows = await this.prisma.sceneCase.findMany({ where: { publishedAt: { not: null } },
      select: { id: true, published: true, publishedVideoId: true, publishedCoverId: true,
        publishedVideo: { select: { duration: true } } }, orderBy: { id: 'asc' } });
    return rows.flatMap(row => {
      const snapshot = SceneCaseMetadataSchema.safeParse(row.published);
      if (!snapshot.success || !row.publishedVideoId) return [];
      const base = `/api/scene-cases/${row.id}`;
      return [{ ...snapshot.data, id: row.id, duration: row.publishedVideo?.duration ?? null,
        videoUrl: `${base}/video/${row.publishedVideoId}`, coverUrl: `${base}/cover/${row.publishedCoverId ?? row.publishedVideoId}` }];
    }).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async adminList() {
    const [cases, categories] = await Promise.all([
      this.prisma.sceneCase.findMany({ include, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }] }),
      this.prisma.sceneCaseCategory.findMany({ orderBy: { name: 'asc' }, select: { name: true } }),
    ]);
    return { cases, categories: categories.map(row => row.name), limits: this.files.limits };
  }

  async upload(actor: string, kind: 'video' | 'cover', req: Request) {
    // Keep a database reference while the request writes so abandoned uploads can be reclaimed.
    const { id } = await this.prisma.sceneCaseAsset.create({ data: {
      kind, bytes: 0, status: 'FAILED', error: '上传未完成，请重新上传', createdById: actor,
    }, select: { id: true } });
    try {
      const bytes = await this.files.receive(req, id, kind);
      await this.prisma.sceneCaseAsset.update({ where: { id }, data: { bytes, status: 'PROCESSING', error: null } });
    } catch (error) {
      await this.files.remove(id).catch(() => undefined);
      throw error;
    }
    await this.queue.enqueue(id);
    return this.asset(id);
  }

  async asset(id: string) {
    const row = await this.prisma.sceneCaseAsset.findUnique({ where: { id }, select: { ...assetSelect, kind: true } });
    if (!row || row.status === 'DELETING') throw new NotFoundException('案例文件不存在');
    return row;
  }

  async publicAsset(id: string, kind: 'video' | 'cover', assetId: string) {
    const row = await this.prisma.sceneCase.findFirst({ where: { id, publishedAt: { not: null } },
      select: { publishedVideoId: true, publishedCoverId: true } });
    const expected = kind === 'video' ? row?.publishedVideoId : row?.publishedCoverId ?? row?.publishedVideoId;
    if (!expected || expected !== assetId) throw new NotFoundException('案例未发布或文件已替换');
    return expected;
  }

  private async assertAssets(tx: Prisma.TransactionClient, draft: SceneCaseDraft) {
    const pairs = [[draft.videoId, 'video'], [draft.coverId, 'cover']] as const;
    const ids = pairs.flatMap(([id]) => id ? [id] : []);
    if (ids.length) await tx.$queryRaw`SELECT id FROM scene_case_assets WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    for (const [id, kind] of pairs) {
      if (!id) continue;
      const asset = await tx.sceneCaseAsset.findUnique({ where: { id } });
      if (asset?.kind !== kind || asset.status !== 'READY') throw new ConflictException('请等待文件处理成功后再保存');
    }
  }

  async save(actor: string, draft: SceneCaseDraft, id?: string, revision?: number) {
    return this.prisma.$transaction(async tx => {
      await this.assertAssets(tx, draft);
      await tx.sceneCaseCategory.upsert({ where: { name: draft.category }, create: { name: draft.category }, update: {} });
      if (!id) return tx.sceneCase.create({ data: { ...draft, createdById: actor, updatedById: actor }, include });
      const changed = await tx.sceneCase.updateMany({ where: { id, revision }, data: { ...draft, updatedById: actor, revision: { increment: 1 } } });
      if (!changed.count) throw new ConflictException('案例已被修改，请刷新后再试');
      return tx.sceneCase.findUniqueOrThrow({ where: { id }, include });
    });
  }

  async publish(id: string, revision: number, actor: string) {
    const row = await this.prisma.sceneCase.findUnique({ where: { id }, include });
    if (!row) throw new NotFoundException('案例不存在');
    if (!row.video || row.video.status !== 'READY' || (row.coverId && row.cover?.status !== 'READY')) {
      throw new ConflictException('请先上传并处理好视频和封面');
    }
    const draft = { title: row.title, category: row.category, description: row.description, sortOrder: row.sortOrder };
    const result = await this.prisma.sceneCase.updateMany({ where: { id, revision }, data: {
      published: draft, publishedVideoId: row.videoId, publishedCoverId: row.coverId,
      publishedAt: new Date(), updatedById: actor, revision: { increment: 1 },
    } });
    if (!result.count) throw new ConflictException('案例已被修改，请刷新后再发布');
  }

  async unpublish(id: string, revision: number, actor: string) {
    const result = await this.prisma.sceneCase.updateMany({ where: { id, revision }, data: {
      publishedAt: null, published: Prisma.DbNull, publishedVideoId: null, publishedCoverId: null,
      updatedById: actor, revision: { increment: 1 },
    } });
    if (!result.count) throw new ConflictException('案例已被修改，请刷新后再操作');
  }

  async delete(id: string, revision: number) {
    const result = await this.prisma.sceneCase.deleteMany({ where: { id, revision, publishedAt: null } });
    if (!result.count) throw new ConflictException('请先下架案例，并刷新页面后再删除');
  }

  async previewAsset(id: string, kind: 'video' | 'cover') {
    const row = await this.asset(id);
    if (row.status !== 'READY' || (kind === 'video' && row.kind !== 'video')) throw new GoneException('文件尚未准备就绪');
    return id;
  }
}
