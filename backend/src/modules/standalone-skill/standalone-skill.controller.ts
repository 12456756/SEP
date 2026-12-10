import {
  Controller, Get, Headers, HttpCode, Param, ParseIntPipe, Post, Put, Query, Request, Res,
  UploadedFile, UseGuards, UseInterceptors, Body,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { UserRole } from '@prisma/client';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AdminStandaloneSkillListQuerySchema, StandaloneSkillAdoptSchema, type StandaloneSkillAdopt, StandaloneSkillCreateSchema, StandaloneSkillIdempotencyKeySchema, StandaloneSkillListQuerySchema, StandaloneSkillRevisionListQuerySchema, StandaloneSkillUpdateSchema } from 'shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SKILL_PACKAGE_MAX_BYTES } from '../skill-package/skill-package.service';
import { StandaloneSkillService } from './standalone-skill.service';

type AuthRequest = { user: { id: string } };
const STANDALONE_SKILL_UPLOAD = { storage: memoryStorage(), limits: { fileSize: SKILL_PACKAGE_MAX_BYTES, files: 1 } };

@ApiTags('Standalone Skills')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('enterprise/standalone-skills')
export class EnterpriseStandaloneSkillController {
  constructor(private readonly service: StandaloneSkillService) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', STANDALONE_SKILL_UPLOAD))
  @ApiOperation({ summary: '保存独立 Skill；保存后待提交，暂不可使用' })
  @ApiConsumes('multipart/form-data')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '同一次保存重试使用相同键' })
  @ApiBody({ schema: { type: 'object', required: ['name', 'file'], properties: {
    name: { type: 'string' }, description: { type: 'string' }, file: { type: 'string', format: 'binary' },
  } } })
  @ApiResponse({ status: 201, description: '已保存并上传，未提交，不可使用' })
  @ApiResponse({ status: 400, description: 'Skill 包损坏或缺少 SKILL.md，保留具体校验信息' })
  @ApiResponse({ status: 403, description: '当前用户没有有效企业身份' })
  @ApiResponse({ status: 413, description: '上传包超过 Skill 包上限' })
  create(
    @Request() req: AuthRequest,
    @Headers('idempotency-key') rawKey: string,
    @Body(new ZodValidationPipe(StandaloneSkillCreateSchema)) body: unknown,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.service.create(req.user.id, StandaloneSkillIdempotencyKeySchema.parse(rawKey), StandaloneSkillCreateSchema.parse(body), file);
  }

  @Put(':id')
  @UseInterceptors(FileInterceptor('file', STANDALONE_SKILL_UPLOAD))
  @ApiOperation({ summary: '保存独立 Skill 的下一修订' })
  @ApiConsumes('multipart/form-data')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '同一次保存重试使用相同键' })
  @ApiBody({ schema: { type: 'object', required: ['name', 'expectedRevision', 'file'], properties: {
    name: { type: 'string' }, description: { type: 'string' }, expectedRevision: { type: 'integer' },
    file: { type: 'string', format: 'binary' },
  } } })
  @ApiResponse({ status: 201, description: '新修订已保存并上传，仍待提交' })
  @ApiResponse({ status: 409, description: '相同键内容冲突或当前修订已变化' })
  saveRevision(
    @Request() req: AuthRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') rawKey: string,
    @Body(new ZodValidationPipe(StandaloneSkillUpdateSchema)) body: unknown,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.service.save(req.user.id, id, StandaloneSkillIdempotencyKeySchema.parse(rawKey), StandaloneSkillUpdateSchema.parse(body), file);
  }

  @Get()
  @ApiOperation({ summary: '企业管理员查看本企业已保存或已提交的独立 Skill' })
  @ApiResponse({ status: 200, description: '稳定排序分页列表' })
  list(@Request() req: AuthRequest, @Query(new ZodValidationPipe(StandaloneSkillListQuerySchema)) query: unknown) {
    return this.service.listEnterprise(req.user.id, StandaloneSkillListQuerySchema.parse(query));
  }

  @Get(':id')
  @ApiOperation({ summary: '查看本企业独立 Skill 的当前已保存修订' })
  @ApiResponse({ status: 200, description: '返回 SKILL.md 正文与包元数据' })
  @ApiResponse({ status: 404, description: '技能不存在或不属于本企业' })
  getOne(@Request() req: AuthRequest, @Param('id') id: string) {
    return this.service.getEnterprise(req.user.id, id);
  }

  @Post(':id/adopt')
  @HttpCode(200)
  @ApiOperation({ summary: '企业管理员采纳已提交版本，成功后本企业成员可用；重复采纳返回原回执' })
  @ApiBody({ schema: { type: 'object', required: ['expectedRevision'], properties: {
    expectedRevision: { type: 'integer', minimum: 1, example: 2 },
  } } })
  @ApiResponse({ status: 200, description: '返回 Skill、采纳人、版本、时间；replayed 表示重复采纳' })
  @ApiResponse({ status: 400, description: 'expectedRevision 非正整数，保留具体字段错误' })
  @ApiResponse({ status: 401, description: '登录凭据无效或会话已失效' })
  @ApiResponse({ status: 403, description: '没有有效企业身份或不是企业管理员' })
  @ApiResponse({ status: 404, description: 'Skill 不存在或不属于本企业' })
  @ApiResponse({ status: 409, description: '尚未提交或版本发生变化，返回具体原因和冲突版本' })
  @ApiResponse({ status: 429, description: '沿用平台频率限制，按 Retry-After 等待' })
  adopt(@Request() req: AuthRequest, @Param('id') id: string,
    @Body(new ZodValidationPipe(StandaloneSkillAdoptSchema)) body: StandaloneSkillAdopt) {
    return this.service.adopt(req.user.id, id, body);
  }

  @Get(':id/revisions')
  @ApiOperation({ summary: '分页查看本企业独立 Skill 的修订记录' })
  @ApiResponse({ status: 200, description: '返回修订包元数据，不包含历史正文' })
  listRevisions(@Request() req: AuthRequest, @Param('id') id: string, @Query(new ZodValidationPipe(StandaloneSkillRevisionListQuerySchema)) query: unknown) {
    return this.service.listRevisionsEnterprise(req.user.id, id, StandaloneSkillRevisionListQuerySchema.parse(query));
  }

  @Get(':id/revisions/:revision/artifact')
  @ApiOperation({ summary: '企业管理员下载已保存的独立 Skill 包' })
  async download(@Request() req: AuthRequest, @Param('id') id: string,
    @Param('revision', ParseIntPipe) revision: number, @Res() res: Response) {
    const file = await this.service.downloadEnterprise(req.user.id, id, revision);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-SHA256', file.sha256);
    res.setHeader('Cache-Control', 'private, no-store');
    res.attachment(file.filename).send(file.buffer);
  }
}

@ApiTags('Admin Standalone Skills')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/standalone-skills')
export class AdminStandaloneSkillController {
  constructor(private readonly service: StandaloneSkillService) {}

  @Get()
  @ApiOperation({ summary: '平台管理员查看各企业已保存或已提交的独立 Skill' })
  @ApiResponse({ status: 200, description: '稳定排序分页列表' })
  list(@Query(new ZodValidationPipe(AdminStandaloneSkillListQuerySchema)) query: unknown) {
    return this.service.listAdmin(AdminStandaloneSkillListQuerySchema.parse(query));
  }

  @Get(':id')
  @ApiOperation({ summary: '平台管理员查看独立 Skill 当前已保存修订' })
  getOne(@Param('id') id: string) { return this.service.getAdmin(id); }

  @Get(':id/revisions')
  @ApiOperation({ summary: '分页查看独立 Skill 的修订记录' })
  @ApiResponse({ status: 200, description: '返回修订包元数据，不包含历史正文' })
  listRevisions(@Param('id') id: string, @Query(new ZodValidationPipe(StandaloneSkillRevisionListQuerySchema)) query: unknown) {
    return this.service.listRevisionsAdmin(id, StandaloneSkillRevisionListQuerySchema.parse(query));
  }

  @Get(':id/revisions/:revision/artifact')
  @ApiOperation({ summary: '平台管理员下载独立 Skill 包' })
  async download(@Param('id') id: string, @Param('revision', ParseIntPipe) revision: number, @Res() res: Response) {
    const file = await this.service.downloadAdmin(id, revision);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-SHA256', file.sha256);
    res.setHeader('Cache-Control', 'private, no-store');
    res.attachment(file.filename).send(file.buffer);
  }
}
