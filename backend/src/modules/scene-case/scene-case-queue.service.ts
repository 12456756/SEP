import { HttpException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Queue, Worker } from 'bullmq';
import { PrismaService } from '../../prisma/prisma.service';
import { resolveRedisOptions } from '../../redis/redis-connection';
import { SceneCaseFilesService } from './scene-case-files.service';

@Injectable()
export class SceneCaseQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SceneCaseQueueService.name);
  private queue?: Queue<{ id: string }>;
  private worker?: Worker<{ id: string }>;
  private running = false;
  private closed = false;
  private initializing?: Promise<void>;
  constructor(private readonly prisma: PrismaService, private readonly files: SceneCaseFilesService, private readonly config: ConfigService) {}

  onModuleInit() {
    const connection = resolveRedisOptions(this.config);
    this.queue = new Queue('scene-case-media', { connection: { ...connection, enableOfflineQueue: false, maxRetriesPerRequest: 1 } });
    this.queue.on('error', () => this.logger.warn('案例队列连接异常'));
    this.worker = new Worker('scene-case-media', job => this.process(job.data.id), {
      connection, autorun: false, concurrency: this.files.limits.processingConcurrency,
    });
    this.worker.on('error', () => this.logger.warn('案例处理队列连接异常'));
    this.worker.on('failed', () => this.logger.warn('案例处理任务异常，后台将重新检查'));
    this.start();
  }

  private start() {
    if (!this.queue || !this.worker || this.worker.isRunning() || this.closed || this.initializing) return;
    this.initializing = this.queue.setGlobalConcurrency(this.files.limits.processingConcurrency).then(() => {
      if (!this.closed) void this.worker?.run().catch(() => this.logger.error('案例队列启动失败'));
    }).catch(() => this.logger.warn('案例队列暂未就绪')).finally(() => { this.initializing = undefined; });
  }

  async onModuleDestroy() {
    this.closed = true;
    await Promise.allSettled([this.worker?.close(), this.queue?.close()]);
  }

  async enqueue(id: string) {
    try {
      await this.queue?.add('prepare', { id }, { jobId: id, removeOnComplete: true, removeOnFail: true });
    } catch { this.logger.warn(`案例文件 ${id} 将由定时任务补入队列`); }
  }

  private async process(id: string) {
    const row = await this.prisma.sceneCaseAsset.findUnique({ where: { id } });
    if (row?.status !== 'PROCESSING') return;
    let duration: number | null;
    try { duration = await this.files.process(id, row.kind); }
    catch (error) {
      await this.prisma.sceneCaseAsset.updateMany({ where: { id, status: 'PROCESSING' },
        data: { status: 'FAILED', error: error instanceof HttpException ? error.message : '文件处理失败，请重新上传' } });
      return;
    }
    await this.prisma.sceneCaseAsset.updateMany({ where: { id, status: 'PROCESSING' }, data: { status: 'READY', duration } });
  }

  @Interval(30_000)
  async maintain() {
    if (this.running || this.closed) return;
    this.running = true;
    try {
      this.start();
      const pending = await this.prisma.sceneCaseAsset.findMany({ where: { status: 'PROCESSING' }, orderBy: { createdAt: 'asc' }, take: 100, select: { id: true } });
      for (const { id } of pending) await this.enqueue(id);
      const unused = { draftVideos: { none: {} }, draftCovers: { none: {} }, liveVideos: { none: {} }, liveCovers: { none: {} } };
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const disposable = { ...unused, OR: [{ status: 'DELETING' as const }, { status: { in: ['READY', 'FAILED'] as ('READY' | 'FAILED')[] }, updatedAt: { lt: cutoff } }] };
      const rows = await this.prisma.sceneCaseAsset.findMany({ where: disposable, take: 30, select: { id: true } });
      for (const { id } of rows) {
        const claimed = await this.prisma.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM scene_case_assets WHERE id = ${id} FOR UPDATE`;
          return tx.sceneCaseAsset.updateMany({ where: { id, ...disposable }, data: { status: 'DELETING' } });
        });
        if (!claimed.count) continue;
        await this.files.remove(id);
        await this.prisma.sceneCaseAsset.deleteMany({ where: { id, status: 'DELETING', ...unused } });
      }
    } catch { this.logger.warn('案例文件维护暂未完成，下轮将重试'); }
    finally { this.running = false; }
  }
}
