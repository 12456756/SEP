import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { JwtAuthGuard } from '../src/modules/auth/jwt-auth.guard';
import { SceneCaseModule } from '../src/modules/scene-case/scene-case.module';

const isolated = process.env.SCENE_CASE_E2E === '1';

(isolated ? describe : describe.skip)('scene cases (isolated PostgreSQL and Redis)', () => {
  let app: INestApplication;
  let directory: string;
  let video: Buffer;
  const root = '/api/admin/scene-cases';
  const admin = 'Bearer scene-test-admin';
  beforeAll(async () => {
    const db = new URL(process.env.DATABASE_URL ?? '');
    const redis = new URL(process.env.REDIS_URL ?? '');
    if (db.hostname !== '127.0.0.1' || !db.pathname.startsWith('/sep_cases_e2e')
      || redis.hostname !== '127.0.0.1' || redis.port === '6379') throw new Error('Dedicated local test services required');
    directory = await mkdtemp(join(tmpdir(), 'sep-scene-case-e2e-'));
    const fixture = join(directory, 'input.mp4');
    await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x180:d=1', '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-threads', '1', '-movflags', '+faststart', fixture], { timeout: 20_000 });
    video = await readFile(fixture);
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ SCENE_CASE_STORAGE_DIR: join(directory, 'storage') })] }),
        ScheduleModule.forRoot(), SceneCaseModule],
    }).overrideGuard(JwtAuthGuard).useValue({
      canActivate(context) {
        const req = context.switchToHttp().getRequest();
        const auth = req.headers.authorization;
        if (auth !== admin && auth !== 'Bearer scene-test-member') throw new UnauthorizedException();
        req.user = { id: 'scene-test-user', role: auth === admin ? 'ADMIN' : 'USER' };
        return true;
      },
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('enforces administrator writes and serves only the current published snapshot', async () => {
    const http = request(app.getHttpServer());
    await http.post(`${root}/assets?kind=video`).set('Content-Type', 'video/mp4').send(video).expect(401);
    await http.post(`${root}/assets?kind=video`).set('Authorization', 'Bearer scene-test-member').set('Content-Type', 'video/mp4').send(video).expect(403);
    const upload = await http.post(`${root}/assets?kind=video`).set('Authorization', admin).set('Content-Type', 'video/mp4').send(video).expect(201);
    const assetId = upload.body.id;
    let status = upload.body.status;
    for (let attempt = 0; attempt < 24 && status === 'PROCESSING'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1250));
      status = (await http.get(`${root}/assets/${assetId}`).set('Authorization', admin).expect(200)).body.status;
    }
    expect(status).toBe('READY');
    const draft = { title: '合同审核案例', category: '法务', description: '检查合同条款。', sortOrder: 1, videoId: assetId, coverId: null };
    const created = (await http.post(root).set('Authorization', admin).send(draft).expect(201)).body;
    const videoUrl = `/api/scene-cases/${created.id}/video/${assetId}`;
    await http.get(videoUrl).expect(404);
    await http.get(`${root}/assets/${assetId}/cover`).expect(401);
    await http.get(`${root}/assets/${assetId}/cover`).set('Authorization', admin).expect('Content-Type', /image\/jpeg/).expect(200);
    await http.post(`${root}/${created.id}/publish`).set('Authorization', admin).send({ revision: created.revision }).expect(204);
    const item = (await http.get('/api/scene-cases').expect(200)).body.find(row => row.id === created.id);
    expect(item).toMatchObject({ title: draft.title, duration: 1, videoUrl });
    await http.get(item.coverUrl).expect('Content-Type', /image\/jpeg/).expect(200);
    const partial = await http.get(videoUrl).set('Range', 'bytes=0-31').expect(206).expect('Content-Range', `bytes 0-31/${video.length}`);
    expect(partial.body).toEqual(video.subarray(0, 32));
    const updated = (await http.patch(`${root}/${created.id}`).set('Authorization', admin)
      .send({ ...draft, title: '仅修改草稿', revision: created.revision + 1 }).expect(200)).body;
    expect((await http.get('/api/scene-cases').expect(200)).body.find(row => row.id === created.id).title).toBe(draft.title);
    await http.post(`${root}/${created.id}/unpublish`).set('Authorization', admin).send({ revision: updated.revision }).expect(204);
    await http.get(videoUrl).expect(404);
    await http.get(item.coverUrl).expect(404);
    await http.delete(`${root}/${created.id}?revision=${updated.revision + 1}`).set('Authorization', admin).expect(204);
  }, 55_000);
});
