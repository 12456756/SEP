import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import sharp from 'sharp';
import type { RedisService } from '../../redis/redis.service';
import { SceneCaseFilesService, sceneRange } from './scene-case-files.service';

describe('scene case files', () => {
  const redis = { redis: { eval: jest.fn().mockResolvedValue(1), zrem: jest.fn().mockResolvedValue(1) } } as unknown as RedisService;
  let root: string;
  let files: SceneCaseFilesService;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sep-scene-test-'));
    files = new SceneCaseFilesService(new ConfigService({ SCENE_CASE_VIDEO_MAX_BYTES: 64 }), redis);
    Object.defineProperty(files, 'root', { value: root });
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('streams a raw upload to disk and serves actual partial bytes', async () => {
    const app = express();
    app.post('/upload', (req, res, next) => { void files.receive(req, 'example', 'video').then(bytes => res.status(201).json({ bytes })).catch(next); });
    app.get('/video', (req, res, next) => { void files.send(req, res, 'example', 'video').catch(next); });
    const data = Buffer.from('0123456789');
    await request(app).post('/upload').set('Content-Type', 'video/mp4').send(data).expect(201, { bytes: 10 });
    const partial = await request(app).get('/video').set('Range', 'bytes=2-5').expect(206).expect('Content-Range', 'bytes 2-5/10');
    expect(partial.body).toEqual(Buffer.from('2345'));
    await request(app).head('/video').set('Range', 'bytes=-2').expect(206).expect('Content-Length', '2');
    await request(app).get('/video').set('Range', 'bytes=20-').expect(416).expect('Content-Range', 'bytes */10');
  });

  it('returns 413 for large uploads and releases the slot on partial files', async () => {
    const app = express();
    app.post('/upload', (req, res, next) => { void files.receive(req, 'oversize', 'video').then(() => res.sendStatus(201)).catch(next); });
    app.use((error: any, _req: any, res: any, _next: any) => { res.sendStatus(error.getStatus()); });
    await request(app).post('/upload').set('Content-Type', 'video/mp4').send(Buffer.alloc(65)).expect(413);
    await new Promise<void>((resolve, reject) => {
      const upload = request(app).post('/upload').set('Content-Type', 'video/mp4').set('Transfer-Encoding', 'chunked');
      upload.write(Buffer.alloc(65));
      upload.end((error, result) => error ? reject(error) : result.status === 413 ? resolve() : reject(result.status));
    });
    expect(redis.redis.zrem).toHaveBeenCalled();
  });

  it('creates a sanitized JPEG preview from a custom image', async () => {
    const bytes = await sharp({ create: { width: 8, height: 6, channels: 3, background: 'blue' } }).png().toBuffer();
    const app = express();
    app.post('/cover', (req, res, next) => { void files.receive(req, 'cover', 'cover').then(() => res.sendStatus(201)).catch(next); });
    await request(app).post('/cover').set('Content-Type', 'image/png').send(bytes).expect(201);
    await files.process('cover', 'cover');
    const metadata = await sharp(join(root, 'cover', 'poster.jpg')).metadata();
    expect(metadata).toMatchObject({ format: 'jpeg', width: 8, height: 6 });
    await writeFile(join(root, 'cover', 'original'), 'invalid');
    await expect(files.process('cover', 'cover')).rejects.toThrow('无法读取封面');
  });

  it('rejects malformed, overflowing and multiple ranges', () => {
    for (const input of ['bytes=-0', 'bytes=2-1', 'bytes=0-1,3-4', 'bytes=-999999999999999999999', 'items=0-1']) {
      expect(sceneRange(input, 10)).toBe(false);
    }
    expect(sceneRange('bytes=-20', 10)).toEqual({ start: 0, end: 9 });
  });
});
