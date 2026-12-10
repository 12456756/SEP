import { ConflictException, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { EnterpriseContextService } from '../enterprise/enterprise-context.service';
import { StandaloneSkillService } from './standalone-skill.service';
import { ClientStandaloneSkillController } from './standalone-skill-client.controller';
import { EnterpriseStandaloneSkillController } from './standalone-skill.controller';

const databaseUrl = process.env.STANDALONE_SKILL_TEST_DATABASE_URL;
const isolated = databaseUrl ? describe : describe.skip;

isolated('Standalone Skill submission with real PostgreSQL transactions', () => {
  let db: PrismaService;
  let service: StandaloneSkillService;
  let app: INestApplication;
  let enterpriseId: string;
  let ownerId: string;
  let otherId: string;
  let memberId: string;
  let foreignId: string;
  let foreignEnterpriseId: string;
  const packages = {
    store: jest.fn(async () => ({ key: 'skills/test-submission.zip', sha256: 'a'.repeat(64), filename: 'test.zip',
      fileCount: 2, totalBytes: 123, content: '# Test', suggested: { name: 'Test', description: 'test' }, warnings: [] })),
    readBytes: jest.fn(async () => Buffer.from('synthetic package bytes')),
  };
  const saved = () => service.create(ownerId, randomUUID(), { name: 'Submission test', description: 'test' }, {} as never);
  const postSubmit = (id: string, userId: string, body: object) => request(app.getHttpServer())
    .post(`/api/client/standalone-skills/${id}/submit`).set('x-test-user', userId).send(body);

  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (target.hostname !== '127.0.0.1' || target.port !== '5432' || target.pathname !== '/sep_standalone_skill_test') {
      throw new Error('Only the dedicated local sep_standalone_skill_test database is allowed');
    }
    db = new PrismaService({ datasourceUrl: databaseUrl });
    await db.$connect();
    service = new StandaloneSkillService(db, new EnterpriseContextService(db), packages as never);
    const module = await Test.createTestingModule({
      controllers: [ClientStandaloneSkillController, EnterpriseStandaloneSkillController],
      providers: [{ provide: StandaloneSkillService, useValue: service }],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate(ctx: ExecutionContext) {
      const req = ctx.switchToHttp().getRequest();
      if (!req.headers['x-test-user']) throw new UnauthorizedException('请先登录');
      req.user = { id: req.headers['x-test-user'] };
      return true;
    } }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  beforeEach(async () => {
    const users = await Promise.all(['owner', 'other', 'foreign', 'member'].map((name) => db.user.create({
      data: { email: `${name}-${randomUUID()}@example.test`, name },
    })));
    [ownerId, otherId, foreignId, memberId] = users.map((user) => user.id);
    const enterprise = await db.enterprise.create({ data: { name: 'Submission test enterprise',
      members: { create: [{ userId: ownerId, role: 'MEMBER' }, { userId: otherId, role: 'ENTERPRISE_ADMIN' }, { userId: memberId, role: 'MEMBER' }] } } });
    enterpriseId = enterprise.id;
    const foreign = await db.enterprise.create({ data: { name: 'Other enterprise', members: { create: { userId: foreignId } } } });
    foreignEnterpriseId = foreign.id;
    packages.readBytes.mockClear();
  });

  afterEach(async () => {
    if (enterpriseId) {
      await db.standaloneSkill.deleteMany({ where: { enterpriseId } });
      await db.enterprise.deleteMany({ where: { id: { in: [enterpriseId, foreignEnterpriseId] } } });
      await db.user.deleteMany({ where: { id: { in: [ownerId, otherId, foreignId, memberId] } } });
    }
  });
  afterAll(async () => { await app?.close(); await db?.$disconnect(); });

  it('allows one submission write across 8 concurrent callers and preserves the original receipt', async () => {
    const skill = await saved();
    const services = Array.from({ length: 8 }, () => new StandaloneSkillService(db, new EnterpriseContextService(db), packages as never));
    const results = await Promise.all(services.map((instance) => instance.submit(ownerId, skill.id, { expectedRevision: 1 })));
    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(results.every((result) => result.canUse && result.usableRevision === 1)).toBe(true);
    expect(new Set(results.map((result) => result.submittedAt!.toISOString())).size).toBe(1);
    expect(await db.standaloneSkillRevision.count({ where: { skillId: skill.id } })).toBe(1);
    expect(await db.standaloneSkill.findUniqueOrThrow({ where: { id: skill.id } }))
      .toMatchObject({ status: 'SUBMITTED', submittedRevision: 1, submittedById: ownerId });
  });

  it('lets exactly one of save and submit win without changing a submitted package', async () => {
    const skill = await saved();
    const results = await Promise.allSettled([
      service.save(ownerId, skill.id, randomUUID(), { name: 'Version 2', description: 'test', expectedRevision: 1 }, {} as never),
      service.submit(ownerId, skill.id, { expectedRevision: 1 }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')!;
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    const row = await db.standaloneSkill.findUniqueOrThrow({ where: { id: skill.id } });
    if (row.status === 'SUBMITTED') {
      expect(row).toMatchObject({ currentRevision: 1, submittedRevision: 1 });
      expect(await db.standaloneSkillRevision.count({ where: { skillId: skill.id } })).toBe(1);
    } else {
      expect(row).toMatchObject({ currentRevision: 2, submittedRevision: null });
      expect(await db.standaloneSkillRevision.count({ where: { skillId: skill.id } })).toBe(2);
    }
  });

  it('returns HTTP 403 before submission and the same original package after submission', async () => {
    const skill = await saved();
    const url = `/api/client/standalone-skills/${skill.id}/artifact`;
    const denied = await request(app.getHttpServer()).get(url).set('x-test-user', ownerId).expect(403);
    expect(denied.body).toMatchObject({ code: 'STANDALONE_SKILL_NOT_SUBMITTED', message: '该 Skill 尚未提交，提交后本人才能使用' });
    expect(packages.readBytes).not.toHaveBeenCalled();
    const submitted = await postSubmit(skill.id, ownerId, { expectedRevision: 1 }).expect(200);
    expect(submitted.body).toMatchObject({ canUse: true, submittedById: ownerId, usableRevision: 1, replayed: false });
    const replay = await postSubmit(skill.id, ownerId, { expectedRevision: 1 }).expect(200);
    expect(replay.body).toMatchObject({ replayed: true, submittedAt: submitted.body.submittedAt });
    await request(app.getHttpServer()).get(url).set('x-test-user', ownerId).expect(200).expect('Content-Type', /application\/zip/)
      .expect('X-SHA256', 'a'.repeat(64));
  });

  it('rejects same-enterprise admins and other-enterprise users without leaking package data', async () => {
    const skill = await saved();
    for (const userId of [otherId, foreignId]) {
      await postSubmit(skill.id, userId, { expectedRevision: 1 }).expect(404);
      await request(app.getHttpServer()).get(`/api/client/standalone-skills/${skill.id}`).set('x-test-user', userId).expect(404);
      await request(app.getHttpServer()).get(`/api/client/standalone-skills/${skill.id}/artifact`).set('x-test-user', userId).expect(404);
    }
    expect(packages.readBytes).not.toHaveBeenCalled();
    const result = await request(app.getHttpServer()).get('/api/client/standalone-skills').set('x-test-user', otherId).expect(200);
    expect(result.body).toMatchObject({ total: 0, items: [] });
  });

  it('keeps submitted rows visible for managers and rejects stale versions with conflict details', async () => {
    const skill = await saved();
    await service.save(ownerId, skill.id, randomUUID(), { name: 'Version 2', description: 'test', expectedRevision: 1 }, {} as never);
    const conflict = await postSubmit(skill.id, ownerId, { expectedRevision: 1 }).expect(409);
    expect(conflict.body).toMatchObject({ code: 'STANDALONE_SKILL_REVISION_CHANGED', details: { expectedRevision: 1, currentRevision: 2 } });
    await service.submit(ownerId, skill.id, { expectedRevision: 2 });
    expect(await service.listEnterprise(otherId, { page: 1, limit: 20 }))
      .toMatchObject({ total: 1, items: [{ id: skill.id, status: 'SUBMITTED' }] });
    expect(await service.listMine(ownerId, { page: 1, limit: 20, status: 'SUBMITTED' }))
      .toMatchObject({ total: 1, items: [{ canUse: true, usableRevision: 2 }] });
    await expect(service.save(ownerId, skill.id, randomUUID(), { name: 'Version 3', description: '', expectedRevision: 2 }, {} as never))
      .rejects.toThrow('该 Skill 已提交，不能修改已提交版本');
  });

  it('returns field errors for invalid input and requires authentication', async () => {
    const skill = await saved();
    await request(app.getHttpServer()).post(`/api/client/standalone-skills/${skill.id}/submit`).send({ expectedRevision: 1 }).expect(401);
    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 1.5 }, { expectedRevision: '1' }]) {
      const result = await postSubmit(skill.id, ownerId, body).expect(400);
      expect(result.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'expectedRevision' })]));
    }
    const row = await db.standaloneSkill.findUniqueOrThrow({ where: { id: skill.id } });
    expect(row.status).toBe('SAVED_NOT_SUBMITTED');
  });

  it('lets exactly one of 8 concurrent adoption requests write the receipt', async () => {
    const skill = await saved();
    await service.submit(ownerId, skill.id, { expectedRevision: 1 });
    await db.enterpriseMember.updateMany({ where: { userId: memberId }, data: { role: 'ENTERPRISE_ADMIN' } });
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => request(app.getHttpServer())
      .post(`/api/enterprise/standalone-skills/${skill.id}/adopt`).set('x-test-user', index % 2 ? memberId : otherId)
      .send({ expectedRevision: 1 }).expect(200)));
    expect(results.filter((result) => !result.body.replayed)).toHaveLength(1);
    expect(new Set(results.map((result) => result.body.adoptedAt)).size).toBe(1);
    const winner = results.find((result) => !result.body.replayed)!.body;
    expect(results.every((result) => result.body.adoptedById === winner.adoptedById && result.body.ownerId === ownerId)).toBe(true);
    expect(await db.standaloneSkillRevision.count({ where: { skillId: skill.id } })).toBe(1);
    const replay = await service.adopt(otherId, skill.id, { expectedRevision: 1 });
    expect(replay).toMatchObject({ replayed: true, adoptedById: winner.adoptedById });
    expect(replay.adoptedAt!.toISOString()).toBe(results[0].body.adoptedAt);
  });

  it('exposes submitted skills to the owner, and only adopted skills to other enterprise members', async () => {
    const skill = await saved();
    const base = '/api/client/standalone-skills/available';
    const available = (userId: string) => request(app.getHttpServer()).get(base).set('x-test-user', userId).expect(200);
    expect((await available(ownerId)).body.total).toBe(0);
    await service.submit(ownerId, skill.id, { expectedRevision: 1 });
    expect((await available(ownerId)).body).toMatchObject({ total: 1, items: [{ id: skill.id, usableRevision: 1, accessSource: 'OWNER_SUBMISSION' }] });
    expect((await available(memberId)).body.total).toBe(0);
    await request(app.getHttpServer()).get(`${base}/${skill.id}/artifact`).set('x-test-user', memberId).expect(404);
    expect(packages.readBytes).not.toHaveBeenCalled();
    await service.adopt(otherId, skill.id, { expectedRevision: 1 });
    const visible = (await available(memberId)).body;
    expect(visible).toMatchObject({ total: 1, items: [{ id: skill.id, canUse: true, usableRevision: 1, accessSource: 'ENTERPRISE_ADOPTION' }] });
    expect(visible.items[0].revisions).toHaveLength(1);
    expect(visible.items[0].revisions[0]).not.toHaveProperty('packageKey');
    await request(app.getHttpServer()).get(`${base}/${skill.id}`).set('x-test-user', memberId).expect(200);
    await request(app.getHttpServer()).get(`${base}/${skill.id}/artifact`).set('x-test-user', memberId).expect(200).expect('X-SHA256', 'a'.repeat(64));
    expect((await available(foreignId)).body.total).toBe(0);
    await request(app.getHttpServer()).get(`${base}/${skill.id}/artifact`).set('x-test-user', foreignId).expect(404);
    await request(app.getHttpServer()).get(`${base}/${skill.id}`).set('x-test-user', foreignId).expect(404);
    await request(app.getHttpServer()).get(base).expect(401);
  });

  it('requires an enterprise admin, a submitted version and exact revision for adoption', async () => {
    const skill = await saved();
    const post = (userId: string, body: object) => request(app.getHttpServer())
      .post(`/api/enterprise/standalone-skills/${skill.id}/adopt`).set('x-test-user', userId).send(body);
    await post(ownerId, { expectedRevision: 1 }).expect(403);
    const notSubmitted = await post(otherId, { expectedRevision: 1 }).expect(409);
    expect(notSubmitted.body).toMatchObject({ code: 'STANDALONE_SKILL_NOT_SUBMITTED' });
    await service.submit(ownerId, skill.id, { expectedRevision: 1 });
    await db.enterpriseMember.updateMany({ where: { userId: foreignId }, data: { role: 'ENTERPRISE_ADMIN' } });
    await post(foreignId, { expectedRevision: 1 }).expect(404);
    const stale = await post(otherId, { expectedRevision: 2 }).expect(409);
    expect(stale.body).toMatchObject({ code: 'STANDALONE_SKILL_SUBMISSION_CHANGED', details: { expectedRevision: 2, submittedRevision: 1 } });
    const invalid = await post(otherId, { expectedRevision: '1' }).expect(400);
    expect(invalid.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'expectedRevision' })]));
    expect((await db.standaloneSkill.findUniqueOrThrow({ where: { id: skill.id } })).adoptedAt).toBeNull();
  });

  it('filters pending adoption separately from saved drafts, and keeps submitted-only access lists intact', async () => {
    await saved();
    const skill = await saved();
    await service.submit(ownerId, skill.id, { expectedRevision: 1 });
    expect(await service.listEnterprise(otherId, { page: 1, limit: 20, adoption: 'PENDING' }))
      .toMatchObject({ total: 1, items: [{ id: skill.id }] });
    expect(await service.listEnterprise(otherId, { page: 1, limit: 20, status: 'SAVED_NOT_SUBMITTED', adoption: 'PENDING' }))
      .toMatchObject({ total: 0 });
    await service.adopt(otherId, skill.id, { expectedRevision: 1 });
    expect(await service.listEnterprise(otherId, { page: 1, limit: 20, adoption: 'PENDING' })).toMatchObject({ total: 0 });
    expect(await service.listAdmin({ page: 1, limit: 20, adoption: 'ADOPTED', enterpriseId }))
      .toMatchObject({ total: 1, items: [{ id: skill.id, adoptedById: otherId }] });
    expect(await service.listMine(memberId, { page: 1, limit: 20 })).toMatchObject({ total: 0 });
    await expect(service.getMine(memberId, skill.id)).rejects.toThrow('独立 Skill 不存在');
    await expect(service.downloadMine(memberId, skill.id)).rejects.toThrow('独立 Skill 不存在');
  });
});
