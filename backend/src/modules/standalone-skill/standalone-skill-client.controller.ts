import { Body, Controller, Get, HttpCode, Param, Post, Query, Request, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { StandaloneSkillListQuerySchema, StandaloneSkillSubmitSchema,
  type StandaloneSkillListQuery, type StandaloneSkillSubmit } from 'shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { StandaloneSkillService } from './standalone-skill.service';

type AuthRequest = { user: { id: string } };

@ApiTags('Client Standalone Skills')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@ApiResponse({ status: 401, description: '登录凭据无效或会话已失效' })
@ApiResponse({ status: 403, description: '当前账号没有有效企业身份' })
@ApiResponse({ status: 429, description: '请求过于频繁，按 Retry-After 等待后重试' })
@Controller('client/standalone-skills')
export class ClientStandaloneSkillController {
  constructor(private readonly service: StandaloneSkillService) {}

  @Get()
  @ApiOperation({ summary: '分页读取本人保存的独立 Skill 及使用资格' })
  @ApiResponse({ status: 200, description: '仅包含当前企业内本人创建的记录；未提交时 canUse=false' })
  @ApiResponse({ status: 400, description: '分页或状态参数有误，返回具体字段错误' })
  list(@Request() req: AuthRequest,
    @Query(new ZodValidationPipe(StandaloneSkillListQuerySchema)) query: StandaloneSkillListQuery) {
    return this.service.listMine(req.user.id, query);
  }

  @Get('available')
  @ApiOperation({ summary: '分页读取本人已提交或本企业已采纳的可用 Skill，与数字员工独立' })
  @ApiResponse({ status: 200, description: '每项返回 canUse=true、usableRevision、accessSource，仅含可用版本' })
  @ApiResponse({ status: 400, description: '查询参数错误，保留字段及原因' })
  listAvailable(@Request() req: AuthRequest,
    @Query(new ZodValidationPipe(StandaloneSkillListQuerySchema)) query: StandaloneSkillListQuery) {
    return this.service.listAvailable(req.user.id, query);
  }

  @Get('available/:id')
  @ApiOperation({ summary: '读取可用 Skill 的已授权版本内容和使用来源' })
  @ApiResponse({ status: 200, description: '仅本人提交版本或企业采纳版本，不包含未授权修订' })
  @ApiResponse({ status: 404, description: 'Skill 不存在或当前账号尚无使用权限' })
  getAvailable(@Request() req: AuthRequest, @Param('id') id: string) {
    return this.service.getAvailable(req.user.id, id);
  }

  @Get('available/:id/artifact')
  @ApiOperation({ summary: '下载本人已提交或企业已采纳的可用版本原包' })
  @ApiResponse({ status: 200, description: 'ZIP 原包，包含脚本和资源，X-SHA256 为摘要' })
  @ApiResponse({ status: 404, description: '无使用权限、可用版本不存在或原包缺失，保留具体原因' })
  async downloadAvailable(@Request() req: AuthRequest, @Param('id') id: string, @Res() res: Response) {
    const file = await this.service.downloadAvailable(req.user.id, id);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-SHA256', file.sha256);
    res.setHeader('Cache-Control', 'private, no-store');
    res.attachment(file.filename).send(file.buffer);
  }

  @Get(':id')
  @ApiOperation({ summary: '读取本人独立 Skill 当前内容、提交记录及使用资格' })
  @ApiResponse({ status: 200, description: '返回 canUse、usableRevision 和提交记录' })
  @ApiResponse({ status: 404, description: '记录不存在或不属于本人' })
  getOne(@Request() req: AuthRequest, @Param('id') id: string) {
    return this.service.getMine(req.user.id, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: '本人提交已保存的指定版本，提交完成后本人可用；重复提交同一版本返回原结果' })
  @ApiBody({ schema: { type: 'object', required: ['expectedRevision'],
    properties: { expectedRevision: { type: 'integer', minimum: 1, example: 1 } } } })
  @ApiResponse({ status: 200, description: '提交成功或重复提交回放；canUse=true，replayed 表示是否回放' })
  @ApiResponse({ status: 400, description: 'expectedRevision 缺失或不是正整数，保留具体字段错误' })
  @ApiResponse({ status: 404, description: '记录不存在或不属于本人；管理员不能代他人提交' })
  @ApiResponse({ status: 409, description: '保存版本已变化或已提交其他版本，保留冲突版本信息' })
  submit(@Request() req: AuthRequest, @Param('id') id: string,
    @Body(new ZodValidationPipe(StandaloneSkillSubmitSchema)) body: StandaloneSkillSubmit) {
    return this.service.submit(req.user.id, id, body);
  }

  @Get(':id/artifact')
  @ApiOperation({ summary: '本人获取已提交版本的 Skill 包；与管理员审阅下载分开授权' })
  @ApiResponse({ status: 200, description: 'ZIP 文件，包含 SKILL.md、脚本和资源；响应头提供 X-SHA256' })
  @ApiResponse({ status: 403, description: 'Skill 尚未提交，code=STANDALONE_SKILL_NOT_SUBMITTED' })
  @ApiResponse({ status: 404, description: '记录不属于本人、提交版本不存在或文件缺失' })
  async download(@Request() req: AuthRequest, @Param('id') id: string, @Res() res: Response) {
    const file = await this.service.downloadMine(req.user.id, id);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-SHA256', file.sha256);
    res.setHeader('Cache-Control', 'private, no-store');
    res.attachment(file.filename).send(file.buffer);
  }
}
