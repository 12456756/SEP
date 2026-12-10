import { ConflictException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import type { SceneCaseFilesService } from './scene-case-files.service';
import type { SceneCaseQueueService } from './scene-case-queue.service';
import { SceneCaseService } from './scene-case.service';

describe('scene case publication', () => {
  const original = { title: '已发布标题', description: '线上简介', category: '办公', sortOrder: 0 };
  const draft = { ...original, title: '新草稿' };
  const rows = {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  };
  const service = new SceneCaseService({ sceneCase: rows } as unknown as PrismaService, {} as SceneCaseFilesService, {} as SceneCaseQueueService);
  beforeEach(() => jest.resetAllMocks());

  it('uses the published snapshot and refuses access to unreleased assets', async () => {
    rows.findMany.mockResolvedValue([{ id: 'case', ...draft, published: original,
      publishedVideoId: 'live-video', publishedCoverId: null, publishedVideo: { duration: 10 } }]);
    rows.findFirst.mockResolvedValue({ publishedVideoId: 'live-video', publishedCoverId: null });
    await expect(service.publicList()).resolves.toEqual([{ ...original, id: 'case', duration: 10,
      videoUrl: '/api/scene-cases/case/video/live-video', coverUrl: '/api/scene-cases/case/cover/live-video' }]);
    await expect(service.publicAsset('case', 'video', 'draft-video')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.publicAsset('case', 'cover', 'live-video')).resolves.toBe('live-video');
    rows.findFirst.mockResolvedValue(null);
    await expect(service.publicAsset('case', 'video', 'live-video')).rejects.toBeInstanceOf(NotFoundException);
    expect(rows.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'case', publishedAt: { not: null } } }));
  });

  it('publishes only ready files with a revision check', async () => {
    rows.findUnique.mockResolvedValue({ ...draft, videoId: 'v', video: { status: 'PROCESSING' }, coverId: null });
    await expect(service.publish('case', 1, 'admin')).rejects.toBeInstanceOf(ConflictException);
    expect(rows.updateMany).not.toHaveBeenCalled();
    rows.findUnique.mockResolvedValue({ ...draft, videoId: 'v', video: { status: 'READY' }, coverId: 'c', cover: { status: 'READY' } });
    rows.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.publish('case', 1, 'admin')).rejects.toBeInstanceOf(ConflictException);
    expect(rows.updateMany).toHaveBeenCalledWith({ where: { id: 'case', revision: 1 }, data: expect.objectContaining({
      published: draft, publishedVideoId: 'v', publishedCoverId: 'c', updatedById: 'admin',
    }) });
  });
});
