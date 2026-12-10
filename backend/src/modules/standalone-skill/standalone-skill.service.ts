import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, StandaloneSkillStatus } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { EnterpriseContextService } from '../enterprise/enterprise-context.service';
import { SkillPackageService, type StoredSkillPackage } from '../skill-package/skill-package.service';
import type { AdminStandaloneSkillListQuery, StandaloneSkillAdopt, StandaloneSkillCreate, StandaloneSkillListQuery, StandaloneSkillRevisionListQuery, StandaloneSkillSubmit, StandaloneSkillUpdate } from 'shared';

const REVISION_SELECT = {
  id: true,
  revision: true,
  packageSha256: true,
  packageFilename: true,
  packageBytes: true,
  packageFileCount: true,
  content: true,
  createdAt: true,
} satisfies Prisma.StandaloneSkillRevisionSelect;

const SKILL_SELECT = {
  id: true,
  enterpriseId: true,
  enterpriseName: true,
  ownerId: true,
  ownerName: true,
  name: true,
  description: true,
  status: true,
  currentRevision: true,
  submittedRevision: true,
  submittedById: true,
  submittedByName: true,
  submittedAt: true,
  adoptedRevision: true,
  adoptedById: true,
  adoptedByName: true,
  adoptedAt: true,
  createdAt: true,
  updatedAt: true,
  revisions: { orderBy: { revision: 'desc' }, take: 1, select: REVISION_SELECT },
} satisfies Prisma.StandaloneSkillSelect;

const REVISION_SUMMARY_SELECT = {
  id: true,
  revision: true,
  packageSha256: true,
  packageFilename: true,
  packageBytes: true,
  packageFileCount: true,
  createdAt: true,
} satisfies Prisma.StandaloneSkillRevisionSelect;

type SavedSkill = Prisma.StandaloneSkillGetPayload<{ select: typeof SKILL_SELECT }>;

const AVAILABLE_SELECT = {
  ...SKILL_SELECT,
  revisions: false,
  submittedVersion: { select: REVISION_SELECT },
  adoptedVersion: { select: REVISION_SELECT },
} satisfies Prisma.StandaloneSkillSelect;
type AvailableSkill = Prisma.StandaloneSkillGetPayload<{ select: typeof AVAILABLE_SELECT }>;

@Injectable()
export class StandaloneSkillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: EnterpriseContextService,
    private readonly packages: SkillPackageService,
  ) {}

  async create(userId: string, idempotencyKey: string, dto: StandaloneSkillCreate, file: Express.Multer.File) {
    const ctx = await this.context.resolve(userId);
    const [stored, identity] = await Promise.all([
      this.packages.store(file),
      this.prisma.enterpriseMember.findUnique({
        where: { id: ctx.memberId },
        select: { user: { select: { name: true } }, enterprise: { select: { name: true } } },
      }),
    ]);
    if (!identity) throw new ForbiddenException('当前企业成员身份已失效');
    const requestHash = this.requestHash(null, 0, dto, stored);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.standaloneSkillRevision.findUnique({
          where: { idempotencyKey },
          include: { skill: { select: SKILL_SELECT } },
        });
        if (existing) return this.replay(existing, requestHash, userId, ctx.enterpriseId);

        const skill = await tx.standaloneSkill.create({ data: {
          enterpriseId: ctx.enterpriseId,
          enterpriseName: identity.enterprise.name,
          ownerId: userId,
          ownerName: identity.user.name,
          name: dto.name,
          description: dto.description,
          status: StandaloneSkillStatus.SAVED_NOT_SUBMITTED,
          currentRevision: 0,
        } });
        const revision = await tx.standaloneSkillRevision.create({ data: {
          skillId: skill.id,
          revision: 1,
          idempotencyKey,
          requestHash,
          ...this.revisionData(stored),
        } });
        const updated = await tx.standaloneSkill.update({
          where: { id: skill.id }, data: { currentRevision: 1 }, select: SKILL_SELECT,
        });
        return { ...updated, savedRevision: revision.revision, replayed: false };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.replayByKey(idempotencyKey, requestHash, userId, ctx.enterpriseId);
      }
      throw error;
    }
  }

  async save(userId: string, skillId: string, idempotencyKey: string, dto: StandaloneSkillUpdate, file: Express.Multer.File) {
    const ctx = await this.context.resolve(userId);
    const stored = await this.packages.store(file);
    const requestHash = this.requestHash(skillId, dto.expectedRevision, dto, stored);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.standaloneSkillRevision.findUnique({
          where: { idempotencyKey }, include: { skill: { select: SKILL_SELECT } },
        });
        if (existing) return this.replay(existing, requestHash, userId, ctx.enterpriseId);

        const current = await tx.standaloneSkill.findFirst({
          where: { id: skillId, enterpriseId: ctx.enterpriseId, ownerId: userId },
          select: { id: true, currentRevision: true, status: true },
        });
        if (!current) throw new NotFoundException('独立 Skill 不存在');
        if (current.status !== StandaloneSkillStatus.SAVED_NOT_SUBMITTED) {
          throw new ConflictException('该 Skill 已提交，不能修改已提交版本');
        }
        if (current.currentRevision !== dto.expectedRevision) {
          throw this.revisionConflict(dto.expectedRevision, current.currentRevision);
        }

        const claimed = await tx.standaloneSkill.updateMany({
          where: {
            id: skillId,
            enterpriseId: ctx.enterpriseId,
            ownerId: userId,
            status: StandaloneSkillStatus.SAVED_NOT_SUBMITTED,
            currentRevision: dto.expectedRevision,
          },
          data: { currentRevision: { increment: 1 }, name: dto.name, description: dto.description },
        });
        if (claimed.count !== 1) {
          const latest = await tx.standaloneSkill.findUnique({ where: { id: skillId }, select: { currentRevision: true, status: true } });
          if (latest?.status === StandaloneSkillStatus.SUBMITTED) {
            throw new ConflictException('该 Skill 已提交，不能修改已提交版本');
          }
          throw this.revisionConflict(dto.expectedRevision, latest?.currentRevision ?? current.currentRevision);
        }
        const nextRevision = dto.expectedRevision + 1;
        await tx.standaloneSkillRevision.create({ data: {
          skillId, revision: nextRevision, idempotencyKey, requestHash, ...this.revisionData(stored),
        } });
        const updated = await tx.standaloneSkill.findUniqueOrThrow({ where: { id: skillId }, select: SKILL_SELECT });
        return { ...updated, savedRevision: nextRevision, replayed: false };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.replayByKey(idempotencyKey, requestHash, userId, ctx.enterpriseId);
      }
      if (error instanceof ConflictException) {
        const replayed = await this.findReplay(idempotencyKey, requestHash, userId, ctx.enterpriseId);
        if (replayed) return replayed;
      }
      throw error;
    }
  }

  async submit(userId: string, id: string, dto: StandaloneSkillSubmit) {
    const ctx = await this.context.resolve(userId);
    return this.prisma.$transaction(async (tx) => {
      const where = { id, ownerId: userId, enterpriseId: ctx.enterpriseId };
      const current = await tx.standaloneSkill.findFirst({ where, select: SKILL_SELECT });
      if (!current) throw new NotFoundException('独立 Skill 不存在');
      if (current.status === StandaloneSkillStatus.SUBMITTED) {
        return this.submissionReplay(current, dto.expectedRevision);
      }
      if (current.currentRevision !== dto.expectedRevision) {
        throw this.revisionConflict(dto.expectedRevision, current.currentRevision);
      }

      // Compare-and-set shares the same row as save(), so only one operation can win.
      const claimed = await tx.standaloneSkill.updateMany({
        where: { ...where, status: StandaloneSkillStatus.SAVED_NOT_SUBMITTED, currentRevision: dto.expectedRevision },
        data: { status: StandaloneSkillStatus.SUBMITTED, submittedRevision: dto.expectedRevision,
          submittedAt: new Date(), submittedById: userId, submittedByName: current.ownerName },
      });
      const latest = await tx.standaloneSkill.findFirst({ where, select: SKILL_SELECT });
      if (!latest) throw new NotFoundException('独立 Skill 不存在');
      if (claimed.count !== 1) {
        if (latest.status === StandaloneSkillStatus.SUBMITTED) return this.submissionReplay(latest, dto.expectedRevision);
        throw this.revisionConflict(dto.expectedRevision, latest.currentRevision);
      }
      return { ...this.personalView(latest), replayed: false };
    });
  }

  async listMine(userId: string, query: StandaloneSkillListQuery) {
    const ctx = await this.context.resolve(userId);
    const result = await this.list({ ...query, enterpriseId: ctx.enterpriseId, ownerId: userId });
    return { ...result, items: result.items.map((skill) => this.personalView(skill)) };
  }

  async adopt(userId: string, id: string, dto: StandaloneSkillAdopt) {
    const ctx = await this.context.resolve(userId);
    this.context.assertEnterpriseAdmin(ctx);
    return this.prisma.$transaction(async (tx) => {
      const where = { id, enterpriseId: ctx.enterpriseId };
      const current = await tx.standaloneSkill.findFirst({ where, select: SKILL_SELECT });
      if (!current) throw new NotFoundException('独立 Skill 不存在');
      if (current.status !== StandaloneSkillStatus.SUBMITTED || !current.submittedAt || !current.submittedRevision) {
        throw new ConflictException({ message: '该 Skill 尚未提交，不能采纳', code: 'STANDALONE_SKILL_NOT_SUBMITTED' });
      }
      if (current.submittedRevision !== dto.expectedRevision) {
        throw new ConflictException({ message: 'Skill 提交版本已变化，请刷新后再采纳',
          code: 'STANDALONE_SKILL_SUBMISSION_CHANGED',
          details: { expectedRevision: dto.expectedRevision, submittedRevision: current.submittedRevision } });
      }
      if (current.adoptedRevision === dto.expectedRevision && current.adoptedAt) {
        return { ...current, replayed: true };
      }
      const member = await tx.enterpriseMember.findUnique({
        where: { id: ctx.memberId }, select: { user: { select: { name: true } } },
      });
      if (!member) throw new ForbiddenException('当前企业成员身份已失效');

      // The original adoption receipt is immutable under duplicate concurrent requests.
      const claimed = await tx.standaloneSkill.updateMany({
        where: { ...where, status: StandaloneSkillStatus.SUBMITTED, submittedRevision: dto.expectedRevision,
          submittedAt: { not: null }, adoptedRevision: current.adoptedRevision, adoptedAt: current.adoptedAt },
        data: { adoptedRevision: dto.expectedRevision, adoptedAt: new Date(), adoptedById: userId, adoptedByName: member.user.name },
      });
      const latest = await tx.standaloneSkill.findFirst({ where, select: SKILL_SELECT });
      if (!latest) throw new NotFoundException('独立 Skill 不存在');
      if (claimed.count !== 1 && (latest.adoptedRevision !== dto.expectedRevision || !latest.adoptedAt)) {
        throw new ConflictException({ message: 'Skill 采纳版本已变化，请刷新后重试',
          code: 'STANDALONE_SKILL_ADOPTION_CHANGED',
          details: { expectedRevision: dto.expectedRevision, adoptedRevision: latest.adoptedRevision } });
      }
      return { ...latest, replayed: claimed.count !== 1 };
    });
  }

  async listAvailable(userId: string, query: StandaloneSkillListQuery) {
    const ctx = await this.context.resolve(userId);
    const where: Prisma.StandaloneSkillWhereInput = {
      AND: [this.availableWhere(userId, ctx.enterpriseId), this.listWhere(query)],
    };
    const [items, total] = await Promise.all([
      this.prisma.standaloneSkill.findMany({ where, select: AVAILABLE_SELECT,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: (query.page - 1) * query.limit, take: query.limit }),
      this.prisma.standaloneSkill.count({ where }),
    ]);
    return { items: items.map((skill) => this.availableView(skill, userId)), total, page: query.page, limit: query.limit };
  }

  async getAvailable(userId: string, id: string) {
    const ctx = await this.context.resolve(userId);
    const skill = await this.prisma.standaloneSkill.findFirst({
      where: { id, ...this.availableWhere(userId, ctx.enterpriseId) }, select: AVAILABLE_SELECT,
    });
    if (!skill) throw new NotFoundException('该 Skill 不存在或当前账号尚无使用权限');
    return this.availableView(skill, userId);
  }

  async downloadAvailable(userId: string, id: string) {
    const skill = await this.getAvailable(userId, id);
    return this.download({ id, enterpriseId: skill.enterpriseId, status: StandaloneSkillStatus.SUBMITTED,
      ...(skill.accessSource === 'OWNER_SUBMISSION'
        ? { ownerId: userId, submittedRevision: skill.usableRevision }
        : { adoptedRevision: skill.usableRevision, adoptedAt: { not: null } }),
    }, skill.usableRevision);
  }

  async getMine(userId: string, id: string) {
    const ctx = await this.context.resolve(userId);
    const skill = await this.prisma.standaloneSkill.findFirst({
      where: { id, ownerId: userId, enterpriseId: ctx.enterpriseId }, select: SKILL_SELECT,
    });
    if (!skill) throw new NotFoundException('独立 Skill 不存在');
    return this.personalView(skill);
  }

  async downloadMine(userId: string, id: string) {
    const skill = await this.getMine(userId, id);
    if (!skill.canUse) {
      throw new ForbiddenException({ message: '该 Skill 尚未提交，提交后本人才能使用',
        code: 'STANDALONE_SKILL_NOT_SUBMITTED' });
    }
    return this.download({ id, ownerId: userId, enterpriseId: skill.enterpriseId,
      status: StandaloneSkillStatus.SUBMITTED, submittedRevision: skill.usableRevision }, skill.usableRevision);
  }

  async listEnterprise(userId: string, query: StandaloneSkillListQuery) {
    const ctx = await this.context.resolve(userId);
    this.context.assertEnterpriseAdmin(ctx);
    return this.list({ ...query, enterpriseId: ctx.enterpriseId });
  }

  async listAdmin(query: AdminStandaloneSkillListQuery) {
    return this.list(query);
  }

  async getEnterprise(userId: string, id: string) {
    const ctx = await this.context.resolve(userId);
    this.context.assertEnterpriseAdmin(ctx);
    const skill = await this.prisma.standaloneSkill.findFirst({
      where: { id, enterpriseId: ctx.enterpriseId }, select: SKILL_SELECT,
    });
    if (!skill) throw new NotFoundException('独立 Skill 不存在');
    return skill;
  }

  async listRevisionsEnterprise(userId: string, id: string, query: StandaloneSkillRevisionListQuery) {
    const ctx = await this.context.resolve(userId);
    this.context.assertEnterpriseAdmin(ctx);
    const skill = await this.prisma.standaloneSkill.findFirst({
      where: { id, enterpriseId: ctx.enterpriseId }, select: { id: true },
    });
    if (!skill) throw new NotFoundException('独立 Skill 不存在');
    return this.listRevisions(id, query);
  }

  async listRevisionsAdmin(id: string, query: StandaloneSkillRevisionListQuery) {
    const skill = await this.prisma.standaloneSkill.findUnique({ where: { id }, select: { id: true } });
    if (!skill) throw new NotFoundException('独立 Skill 不存在');
    return this.listRevisions(id, query);
  }

  async getAdmin(id: string) {
    const skill = await this.prisma.standaloneSkill.findUnique({ where: { id }, select: SKILL_SELECT });
    if (!skill) throw new NotFoundException('独立 Skill 不存在');
    return skill;
  }

  async downloadEnterprise(userId: string, id: string, revision: number) {
    const ctx = await this.context.resolve(userId);
    this.context.assertEnterpriseAdmin(ctx);
    return this.download({ id, enterpriseId: ctx.enterpriseId }, revision);
  }

  async downloadAdmin(id: string, revision: number) {
    return this.download({ id }, revision);
  }

  private listWhere(query: StandaloneSkillListQuery & { enterpriseId?: string; ownerId?: string }): Prisma.StandaloneSkillWhereInput {
    return {
      ...(query.status ? { status: query.status } : {}),
      ...(query.adoption === 'ADOPTED' ? { adoptedRevision: { not: null }, adoptedAt: { not: null } } : {}),
      ...(query.adoption === 'PENDING' ? { AND: [{ status: StandaloneSkillStatus.SUBMITTED, adoptedRevision: null }] } : {}),
      ...(query.enterpriseId ? { enterpriseId: query.enterpriseId } : {}),
      ...(query.ownerId ? { ownerId: query.ownerId } : {}),
      ...(query.q ? { OR: [
        { name: { contains: query.q, mode: 'insensitive' } },
        { description: { contains: query.q, mode: 'insensitive' } },
        { ownerName: { contains: query.q, mode: 'insensitive' } },
        { enterpriseName: { contains: query.q, mode: 'insensitive' } },
      ] } : {}),
    };
  }

  private async list(query: StandaloneSkillListQuery & { enterpriseId?: string; ownerId?: string }) {
    const where = this.listWhere(query);
    const [items, total] = await Promise.all([
      this.prisma.standaloneSkill.findMany({
        where, select: SKILL_SELECT,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.standaloneSkill.count({ where }),
    ]);
    return { items, total, page: query.page, limit: query.limit };
  }

  private async listRevisions(skillId: string, query: StandaloneSkillRevisionListQuery) {
    const where = { skillId };
    const [items, total] = await Promise.all([
      this.prisma.standaloneSkillRevision.findMany({
        where,
        select: REVISION_SUMMARY_SELECT,
        orderBy: { revision: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.standaloneSkillRevision.count({ where }),
    ]);
    return { items, total, page: query.page, limit: query.limit };
  }

  private async download(where: Prisma.StandaloneSkillWhereInput, revisionNumber: number) {
    const revision = await this.prisma.standaloneSkillRevision.findFirst({
      where: { revision: revisionNumber, skill: where },
      select: { packageKey: true, packageSha256: true, packageFilename: true },
    });
    if (!revision) throw new NotFoundException('独立 Skill 文件不存在');
    const buffer = await this.packages.readBytes(revision.packageKey);
    return { buffer, filename: revision.packageFilename, sha256: revision.packageSha256 };
  }

  private revisionData(stored: StoredSkillPackage) {
    return {
      packageKey: stored.key,
      packageSha256: stored.sha256,
      packageFilename: stored.filename,
      packageBytes: stored.totalBytes,
      packageFileCount: stored.fileCount,
      content: stored.content,
    };
  }

  private requestHash(skillId: string | null, expectedRevision: number, dto: StandaloneSkillCreate, stored: StoredSkillPackage) {
    return createHash('sha256').update(JSON.stringify([
      1, skillId, expectedRevision, dto.name, dto.description, stored.sha256,
    ])).digest('hex');
  }

  private async replayByKey(idempotencyKey: string, requestHash: string, userId: string, enterpriseId: string) {
    const result = await this.findReplay(idempotencyKey, requestHash, userId, enterpriseId);
    if (!result) throw new NotFoundException('保存请求结果不存在');
    return result;
  }

  private async findReplay(idempotencyKey: string, requestHash: string, userId: string, enterpriseId: string) {
    const revision = await this.prisma.standaloneSkillRevision.findUnique({
      where: { idempotencyKey },
      include: { skill: { select: SKILL_SELECT } },
    });
    if (!revision) return null;
    return this.replay(revision, requestHash, userId, enterpriseId);
  }

  private replay(
    revision: { idempotencyKey: string; requestHash: string; revision: number; skill: SavedSkill },
    requestHash: string,
    userId: string,
    enterpriseId: string,
  ) {
    if (revision.skill.ownerId !== userId || revision.skill.enterpriseId !== enterpriseId) {
      throw new ConflictException('Idempotency-Key 已被其他保存操作使用，请为新的操作生成新键');
    }
    if (revision.requestHash !== requestHash) {
      throw new ConflictException('Idempotency-Key 已用于不同的保存内容');
    }
    return { ...revision.skill, savedRevision: revision.revision, replayed: true };
  }

  private personalView(skill: SavedSkill) {
    const canUse = skill.status === StandaloneSkillStatus.SUBMITTED && skill.submittedAt !== null &&
      skill.submittedRevision !== null && skill.submittedRevision > 0;
    return { ...skill, canUse, usableRevision: canUse ? skill.submittedRevision : null };
  }

  private availableWhere(userId: string, enterpriseId: string): Prisma.StandaloneSkillWhereInput {
    return { enterpriseId, status: StandaloneSkillStatus.SUBMITTED, OR: [
      { ownerId: userId, submittedRevision: { gt: 0 }, submittedAt: { not: null } },
      { adoptedRevision: { gt: 0 }, adoptedAt: { not: null } },
    ] };
  }

  private availableView(skill: AvailableSkill, userId: string) {
    const { submittedVersion, adoptedVersion, ...record } = skill;
    const isOwner = record.ownerId === userId;
    const version = isOwner ? submittedVersion : adoptedVersion;
    if (!version) throw new NotFoundException('该 Skill 的可用版本不存在');
    return { ...record, revisions: [version], canUse: true, usableRevision: version.revision,
      accessSource: isOwner ? 'OWNER_SUBMISSION' as const : 'ENTERPRISE_ADOPTION' as const };
  }

  private submissionReplay(skill: SavedSkill, expectedRevision: number) {
    if (skill.submittedRevision !== expectedRevision) {
      throw new ConflictException({ message: 'Skill 已提交其他版本，请刷新后查看提交结果',
        code: 'STANDALONE_SKILL_SUBMISSION_CHANGED',
        details: { expectedRevision, submittedRevision: skill.submittedRevision, currentRevision: skill.currentRevision } });
    }
    return { ...this.personalView(skill), replayed: true };
  }

  private revisionConflict(expectedRevision: number, currentRevision: number) {
    return new ConflictException({
      statusCode: 409,
      message: 'Skill 版本已变化，请刷新后重试',
      code: 'STANDALONE_SKILL_REVISION_CHANGED',
      details: { expectedRevision, currentRevision },
    });
  }
}
