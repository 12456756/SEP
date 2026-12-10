import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { StandaloneSkillStatus } from '@prisma/client';
import { StandaloneSkillService } from './standalone-skill.service';

const stored = {
  key: 'skills/'.concat('a'.repeat(64), '.zip'),
  sha256: 'a'.repeat(64),
  filename: 'demo.zip',
  fileCount: 2,
  totalBytes: 128,
  content: '# Demo',
  suggested: { name: 'Demo', description: 'demo' },
  warnings: [],
};

const skill = (revision = 1) => ({
  id: 'skill-1', enterpriseId: 'ent-1', enterpriseName: '企业', ownerId: 'user-1', ownerName: '用户',
  name: 'Demo', description: 'demo', status: StandaloneSkillStatus.SAVED_NOT_SUBMITTED,
  currentRevision: revision, createdAt: new Date(), updatedAt: new Date(), revisions: [{
    id: 'rev-1', revision, packageSha256: stored.sha256, packageFilename: stored.filename,
    packageBytes: stored.totalBytes, packageFileCount: stored.fileCount, content: stored.content, createdAt: new Date(),
  }],
  submittedRevision: null, submittedById: null, submittedByName: null, submittedAt: null,
  adoptedRevision: null, adoptedById: null, adoptedByName: null, adoptedAt: null,
});

function setup() {
  const tx: any = {
    standaloneSkill: {
      create: jest.fn().mockResolvedValue({ id: 'skill-1' }),
      update: jest.fn().mockResolvedValue(skill()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({ id: 'skill-1', currentRevision: 1, status: StandaloneSkillStatus.SAVED_NOT_SUBMITTED }),
      findUnique: jest.fn().mockResolvedValue(skill()),
      findUniqueOrThrow: jest.fn().mockResolvedValue(skill(2)),
    },
    standaloneSkillRevision: {
      create: jest.fn().mockResolvedValue({ revision: 1 }),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    enterpriseMember: { findUnique: jest.fn().mockResolvedValue({ user: { name: '企业管理员' } }) },
  };
  const prisma: any = {
    $transaction: jest.fn(async (callback: (value: any) => unknown) => callback(tx)),
    enterpriseMember: { findUnique: jest.fn().mockResolvedValue({ user: { name: '用户' }, enterprise: { name: '企业' } }) },
    standaloneSkill: {
      findUnique: jest.fn().mockResolvedValue(skill()),
      findFirst: jest.fn().mockResolvedValue({ id: 'skill-1' }),
    },
    standaloneSkillRevision: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([{ id: 'rev-1', revision: 1, packageFilename: 'demo.zip' }]),
      count: jest.fn().mockResolvedValue(1),
    },
  };
  const context: any = {
    resolve: jest.fn().mockResolvedValue({ enterpriseId: 'ent-1', memberId: 'member-1', role: 'ENTERPRISE_ADMIN' }),
    assertEnterpriseAdmin: jest.fn(),
  };
  const packages: any = { store: jest.fn().mockResolvedValue(stored), readBytes: jest.fn().mockResolvedValue(Buffer.from('zip')) };
  return { service: new StandaloneSkillService(prisma, context, packages), prisma, tx, packages, context };
}

describe('StandaloneSkillService', () => {
  it('saves a standalone package without touching employee capabilities', async () => {
    const { service, prisma, tx } = setup();
    const result = await service.create('user-1', 'save-key-00000001', { name: 'Demo', description: 'demo' }, {} as never);
    expect(result).toMatchObject({ id: 'skill-1', savedRevision: 1, replayed: false, status: 'SAVED_NOT_SUBMITTED' });
    expect(tx.standaloneSkillRevision.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ revision: 1, idempotencyKey: 'save-key-00000001' }) }));
    expect(prisma).not.toHaveProperty('skillVersion');
  });

  it('replays the same idempotency key and rejects changed content', async () => {
    const second = setup();
    second.tx.standaloneSkillRevision.findUnique.mockResolvedValue({
      idempotencyKey: 'save-key-00000001', requestHash: 'wrong', revision: 1, skill: skill(),
    });
    await expect(second.service.create('user-1', 'save-key-00000001', { name: 'Demo', description: 'demo' }, {} as never)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a stale concurrent revision without overwriting the newer save', async () => {
    const { service, tx } = setup();
    tx.standaloneSkill.findFirst.mockResolvedValue({ id: 'skill-1', currentRevision: 2, status: StandaloneSkillStatus.SAVED_NOT_SUBMITTED });
    await expect(service.save('user-1', 'skill-1', 'save-key-00000002', { name: 'Demo', description: 'demo', expectedRevision: 1 }, {} as never)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.standaloneSkill.updateMany).not.toHaveBeenCalled();
  });

  it('does not allow a submitted record to be edited', async () => {
    const { service, tx } = setup();
    tx.standaloneSkill.findFirst.mockResolvedValue({ id: 'skill-1', currentRevision: 1, status: 'SUBMITTED' });
    await expect(service.save('user-1', 'skill-1', 'save-key-00000003', { name: 'Demo', description: 'demo', expectedRevision: 1 }, {} as never)).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns not found when an admin requests a missing standalone skill', async () => {
    const { service, prisma } = setup();
    prisma.standaloneSkill.findUnique.mockResolvedValue(null);
    await expect(service.getAdmin('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists revision metadata without returning historical package content', async () => {
    const { service, prisma } = setup();
    const result = await service.listRevisionsAdmin('skill-1', { page: 1, limit: 10 });
    expect(result).toMatchObject({ total: 1, page: 1, limit: 10, items: [{ revision: 1 }] });
    expect(prisma.standaloneSkillRevision.findMany).toHaveBeenCalledWith(expect.objectContaining({
      skip: 0, take: 10, select: expect.not.objectContaining({ content: true }),
    }));
  });

  it('checks enterprise ownership before listing revision history', async () => {
    const { service, prisma, context } = setup();
    prisma.standaloneSkill.findFirst.mockResolvedValue(null);
    await expect(service.listRevisionsEnterprise('user-1', 'other-skill', { page: 1, limit: 10 }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(context.assertEnterpriseAdmin).toHaveBeenCalled();
    expect(prisma.standaloneSkillRevision.findMany).not.toHaveBeenCalled();
  });

  it('submits the owned version and grants personal access in the same transaction', async () => {
    const { service, tx } = setup();
    const submitted = { ...skill(), status: StandaloneSkillStatus.SUBMITTED,
      submittedRevision: 1, submittedById: 'user-1', submittedByName: '用户', submittedAt: new Date() };
    tx.standaloneSkill.findFirst.mockResolvedValueOnce(skill()).mockResolvedValueOnce(submitted);
    const result = await service.submit('user-1', 'skill-1', { expectedRevision: 1 });
    expect(result).toMatchObject({ canUse: true, usableRevision: 1, replayed: false, submittedById: 'user-1' });
    expect(tx.standaloneSkill.updateMany).toHaveBeenCalledWith({
      where: { id: 'skill-1', enterpriseId: 'ent-1', ownerId: 'user-1', status: 'SAVED_NOT_SUBMITTED', currentRevision: 1 },
      data: { status: 'SUBMITTED', submittedRevision: 1, submittedById: 'user-1', submittedByName: '用户', submittedAt: expect.any(Date) },
    });
  });

  it('replays a submitted version without changing the contributor or timestamp', async () => {
    const { service, tx } = setup();
    const submittedAt = new Date('2026-12-10T08:00:00Z');
    tx.standaloneSkill.findFirst.mockResolvedValue({ ...skill(), status: 'SUBMITTED', submittedRevision: 1,
      submittedById: 'user-1', submittedByName: '用户', submittedAt });
    await expect(service.submit('user-1', 'skill-1', { expectedRevision: 1 }))
      .resolves.toMatchObject({ canUse: true, replayed: true, submittedAt });
    expect(tx.standaloneSkill.updateMany).not.toHaveBeenCalled();
    await expect(service.submit('user-1', 'skill-1', { expectedRevision: 2 }))
      .rejects.toMatchObject({ response: { code: 'STANDALONE_SKILL_SUBMISSION_CHANGED', details: { submittedRevision: 1 } } });
  });

  it('returns a precise conflict when another save wins against submission', async () => {
    const { service, tx } = setup();
    tx.standaloneSkill.findFirst.mockResolvedValueOnce(skill()).mockResolvedValueOnce(skill(2));
    tx.standaloneSkill.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.submit('user-1', 'skill-1', { expectedRevision: 1 }))
      .rejects.toMatchObject({ response: { code: 'STANDALONE_SKILL_REVISION_CHANGED', details: { expectedRevision: 1, currentRevision: 2 } } });
  });

  it('checks owner and enterprise scope before submission', async () => {
    const { service, tx } = setup();
    tx.standaloneSkill.findFirst.mockResolvedValue(null);
    await expect(service.submit('other-user', 'skill-1', { expectedRevision: 1 })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.standaloneSkill.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'skill-1', ownerId: 'other-user', enterpriseId: 'ent-1' },
    }));
    expect(tx.standaloneSkill.updateMany).not.toHaveBeenCalled();
  });

  it('rejects personal download before submission without reading package storage', async () => {
    const { service, prisma, packages } = setup();
    prisma.standaloneSkill.findFirst.mockResolvedValue(skill());
    await expect(service.downloadMine('user-1', 'skill-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(packages.readBytes).not.toHaveBeenCalled();
  });

  it('preserves a storage failure instead of converting it into submission or permission errors', async () => {
    const { service, prisma, packages } = setup();
    prisma.standaloneSkill.findFirst.mockResolvedValue({ ...skill(), status: 'SUBMITTED', submittedRevision: 1, submittedAt: new Date() });
    prisma.standaloneSkillRevision.findFirst = jest.fn().mockResolvedValue({ packageKey: stored.key, packageSha256: stored.sha256, packageFilename: stored.filename });
    const missing = new NotFoundException('原始 Skill 包已丢失');
    packages.readBytes.mockRejectedValue(missing);
    await expect(service.downloadMine('user-1', 'skill-1')).rejects.toBe(missing);
  });

  it('does not replay another users save result even with the same key and package', async () => {
    const { service, tx } = setup();
    tx.standaloneSkillRevision.findUnique.mockResolvedValue({ requestHash: 'irrelevant', revision: 1, skill: skill() });
    await expect(service.create('user-2', 'save-key-00000001', { name: 'Demo', description: 'demo' }, {} as never))
      .rejects.toThrow('Idempotency-Key 已被其他保存操作使用');
  });

  it('adopts the submitted revision without changing ownership or submission', async () => {
    const { service, tx, context } = setup();
    const submitted = { ...skill(2), status: 'SUBMITTED', submittedRevision: 2, submittedAt: new Date() };
    const adopted = { ...submitted, adoptedRevision: 2, adoptedAt: new Date(), adoptedById: 'admin-1', adoptedByName: '企业管理员' };
    tx.standaloneSkill.findFirst.mockResolvedValueOnce(submitted).mockResolvedValueOnce(adopted);
    await expect(service.adopt('admin-1', 'skill-1', { expectedRevision: 2 }))
      .resolves.toMatchObject({ adoptedRevision: 2, adoptedById: 'admin-1', ownerId: 'user-1', replayed: false });
    expect(context.assertEnterpriseAdmin).toHaveBeenCalled();
    expect(tx.standaloneSkill.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'skill-1', enterpriseId: 'ent-1', submittedRevision: 2, adoptedRevision: null, adoptedAt: null }),
      data: { adoptedRevision: 2, adoptedAt: expect.any(Date), adoptedById: 'admin-1', adoptedByName: '企业管理员' },
    });
  });

  it('rejects adoption before submission or with a stale submitted revision', async () => {
    const { service, tx } = setup();
    tx.standaloneSkill.findFirst.mockResolvedValue(skill());
    await expect(service.adopt('admin-1', 'skill-1', { expectedRevision: 1 }))
      .rejects.toMatchObject({ response: { code: 'STANDALONE_SKILL_NOT_SUBMITTED', message: '该 Skill 尚未提交，不能采纳' } });
    tx.standaloneSkill.findFirst.mockResolvedValue({ ...skill(2), status: 'SUBMITTED', submittedRevision: 2, submittedAt: new Date() });
    await expect(service.adopt('admin-1', 'skill-1', { expectedRevision: 1 }))
      .rejects.toMatchObject({ response: { code: 'STANDALONE_SKILL_SUBMISSION_CHANGED', details: { expectedRevision: 1, submittedRevision: 2 } } });
    expect(tx.standaloneSkill.updateMany).not.toHaveBeenCalled();
  });

  it('replays the original adoption receipt after a concurrent adoption wins', async () => {
    const { service, tx } = setup();
    const submitted = { ...skill(), status: 'SUBMITTED', submittedRevision: 1, submittedAt: new Date() };
    const adoptedAt = new Date('2026-12-10T09:00:00Z');
    const adopted = { ...submitted, adoptedRevision: 1, adoptedAt, adoptedById: 'first-admin' };
    tx.standaloneSkill.findFirst.mockResolvedValueOnce(submitted).mockResolvedValueOnce(adopted);
    tx.standaloneSkill.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.adopt('second-admin', 'skill-1', { expectedRevision: 1 }))
      .resolves.toMatchObject({ replayed: true, adoptedById: 'first-admin', adoptedAt });
  });

  it('does not change errors from package storage on an authorized member download', async () => {
    const { service, prisma, packages } = setup();
    prisma.standaloneSkill.findFirst.mockResolvedValue({ ...skill(), status: 'SUBMITTED', adoptedRevision: 1, adoptedAt: new Date(),
      submittedVersion: skill().revisions[0], adoptedVersion: skill().revisions[0] });
    prisma.standaloneSkillRevision.findFirst = jest.fn().mockResolvedValue({ packageKey: stored.key, packageSha256: stored.sha256, packageFilename: stored.filename });
    const missing = new NotFoundException('原始 Skill 包已丢失');
    packages.readBytes.mockRejectedValue(missing);
    await expect(service.downloadAvailable('member-1', 'skill-1')).rejects.toBe(missing);
  });
});
