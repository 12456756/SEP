import { BadRequestException, HttpException, Injectable, Logger, NotFoundException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassThrough, Transform } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import sharp from 'sharp';
import { RedisService } from '../../redis/redis.service';
import { SceneCaseIdSchema, SCENE_CASE_DEFAULT_VIDEO_BYTES, SCENE_CASE_DEFAULT_COVER_BYTES } from 'shared';

const run = promisify(execFile);
const UPLOAD_MS = 300_000;
export function sceneRange(range: string | undefined, size: number) {
  if (!range) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return false;
  if ([match[1], match[2]].some(value => value !== '' && !Number.isSafeInteger(Number(value)))) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size || start < 0) return false;
  return { start, end };
}

@Injectable()
export class SceneCaseFilesService {
  private readonly logger = new Logger(SceneCaseFilesService.name);
  readonly root: string;
  readonly limits: { videoBytes: number; coverBytes: number; uploadConcurrency: number; processingConcurrency: number; threads: number };
  constructor(config: ConfigService, private readonly redis: RedisService) {
    this.root = resolve(config.get<string>('SCENE_CASE_STORAGE_DIR') || join(process.cwd(), 'uploads', 'scene-cases'));
    const number = (key: string, fallback: number, max: number) => {
      const value = Number(config.get(key, fallback));
      if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new ServiceUnavailableException(`无效的场景案例配置：${key}`);
      return value;
    };
    this.limits = {
      videoBytes: number('SCENE_CASE_VIDEO_MAX_BYTES', SCENE_CASE_DEFAULT_VIDEO_BYTES, 512 * 1024 * 1024),
      coverBytes: number('SCENE_CASE_COVER_MAX_BYTES', SCENE_CASE_DEFAULT_COVER_BYTES, 20 * 1024 * 1024),
      uploadConcurrency: number('SCENE_CASE_UPLOAD_CONCURRENCY', 2, 16),
      processingConcurrency: number('SCENE_CASE_PROCESS_CONCURRENCY', 1, 8),
      threads: number('SCENE_CASE_FFMPEG_THREADS', 1, 8),
    };
  }
  directory(id: string) {
    if (!SceneCaseIdSchema.safeParse(id).success) throw new NotFoundException('案例文件不存在');
    return join(this.root, id);
  }
  async acquire() {
    const key = 'sep:scene-case:uploads';
    const token = randomUUID();
    let accepted: unknown;
    try {
      accepted = await this.redis.redis.eval(`
        local t=redis.call('TIME')
        local now=t[1]*1000+math.floor(t[2]/1000)
        redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
        if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end
        redis.call('ZADD',KEYS[1],now+tonumber(ARGV[2]),ARGV[3])
        redis.call('PEXPIRE',KEYS[1],ARGV[2])
        return 1`, 1, key, this.limits.uploadConcurrency, UPLOAD_MS + 30_000, token);
    } catch {
      throw new ServiceUnavailableException('案例上传服务暂不可用');
    }
    if (accepted !== 1) throw new HttpException('正在上传的视频或封面过多，请稍后重试', 429);
    return async () => { await this.redis.redis.zrem(key, token).catch(() => this.logger.warn('案例上传名额将自动过期')); };
  }

  async receive(req: Request, id: string, kind: 'video' | 'cover') {
    const mime = req.headers['content-type']?.split(';')[0];
    if (kind === 'video' ? mime !== 'video/mp4' : !['image/png', 'image/jpeg', 'image/webp'].includes(mime ?? '')) {
      throw new BadRequestException(kind === 'video' ? '请上传 MP4 文件' : '封面仅支持 JPG、PNG 或 WebP');
    }
    const limit = kind === 'video' ? this.limits.videoBytes : this.limits.coverBytes;
    if (Number(req.headers['content-length'] ?? 0) > limit) throw new PayloadTooLargeException('文件超过上传大小上限');
    const release = await this.acquire();
    const directory = this.directory(id);
    try {
      await mkdir(directory, { recursive: true });
      let bytes = 0;
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          callback(bytes > limit ? new PayloadTooLargeException('文件超过上传大小上限') : null, chunk);
        },
      });
      // Keep the HTTP socket alive when a chunked upload crosses the limit so the handler can return 413.
      const source = new PassThrough();
      const disconnected = new AbortController();
      const abort = () => disconnected.abort();
      req.once('aborted', abort);
      req.once('error', abort);
      if (req.aborted) abort();
      try {
        const writing = pipeline(source, meter, createWriteStream(join(directory, 'original'), { flags: 'wx' }),
          { signal: AbortSignal.any([AbortSignal.timeout(UPLOAD_MS), disconnected.signal]) });
        req.pipe(source);
        await writing;
      } finally {
        req.unpipe(source);
        req.off('aborted', abort);
        req.off('error', abort);
        if (!req.complete && !req.destroyed) req.resume();
      }
      if (!bytes) throw new BadRequestException('上传文件为空');
      return bytes;
    } catch (error) {
      await this.remove(id);
      if (error instanceof HttpException) throw error;
      throw new BadRequestException('上传未完成或文件保存失败，请重试');
    } finally { await release(); }
  }

  async process(id: string, kind: string) {
    const directory = this.directory(id);
    const source = join(directory, 'original');
    const temp = join(directory, `poster-${randomUUID()}.jpg`);
    const poster = join(directory, 'poster.jpg');
    try {
      if (kind === 'cover') {
        const image = sharp(source, { limitInputPixels: 40_000_000 });
        const meta = await image.metadata();
        if (!['jpeg', 'png', 'webp'].includes(meta.format ?? '')) throw new BadRequestException('封面文件格式不正确');
        await image.rotate().resize(1920, 1080, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toFile(temp);
        await rename(temp, poster);
        return null;
      }
      const input = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-threads', String(this.limits.threads)];
      const { stdout } = await run('ffprobe', ['-v', 'error', ...input,
        '-show_entries', 'format=format_name,duration:format_tags=major_brand:stream=index,codec_type,codec_name,pix_fmt,width,height:stream_disposition=attached_pic',
        '-of', 'json', source], { timeout: 30_000, maxBuffer: 256 * 1024 });
      const info = JSON.parse(stdout);
      const video = info.streams?.find((stream: any) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
      const duration = Number(info.format?.duration);
      if (!String(info.format?.format_name ?? '').split(',').includes('mp4') || !info.format?.tags?.major_brand
        || /^(qt\s|3g)/i.test(info.format.tags.major_brand) || video?.codec_name !== 'h264'
        || video?.pix_fmt !== 'yuv420p' || !Number.isFinite(duration) || duration <= 0
        || !video.width || !video.height || video.width > 4096 || video.height > 4096
        || info.streams.some((stream: any) => stream.codec_type === 'audio' && stream.codec_name !== 'aac')) {
        throw new BadRequestException('请上传 H.264、yuv420p 编码的 MP4（音频 AAC 或无音频，最大 4096×4096）');
      }
      await run('ffmpeg', ['-nostdin', '-v', 'error', ...input,
        '-i', source, '-map', `0:${video.index}`, '-frames:v', '1', '-filter_threads', String(this.limits.threads),
        '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease', '-threads', String(this.limits.threads), '-y', temp],
      { timeout: 60_000, maxBuffer: 128 * 1024 });
      await rename(temp, poster);
      return duration;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new BadRequestException(kind === 'video' ? '视频无法解析或提取第一帧，请检查文件和编码' : '无法读取封面，请检查图片文件');
    } finally { await rm(temp, { force: true }); }
  }

  async remove(id: string) { await rm(this.directory(id), { recursive: true, force: true }); }

  async send(req: Request, res: Response, id: string, kind: 'video' | 'cover') {
    const path = join(this.directory(id), kind === 'video' ? 'original' : 'poster.jpg');
    const file = await stat(path).catch(() => { throw new NotFoundException('案例文件不存在'); });
    if (!file.isFile() || !file.size) throw new NotFoundException('案例文件不存在');
    res.setHeader('Content-Type', kind === 'video' ? 'video/mp4' : 'image/jpeg');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const range = sceneRange(req.headers.range, file.size);
    if (range === false) { res.status(416).setHeader('Content-Range', `bytes */${file.size}`); res.end(); return; }
    res.status(range ? 206 : 200);
    if (range) res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
    res.setHeader('Content-Length', range ? range.end - range.start + 1 : file.size);
    if (req.method === 'HEAD') { res.end(); return; }
    await pipeline(createReadStream(path, range || undefined), res).catch(error => {
      if (!res.destroyed) throw error;
    });
  }
}
