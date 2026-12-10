import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { SceneCaseDeleteSchema, SceneCaseDraftSchema, SceneCaseIdSchema, SceneCaseRevisionSchema, SceneCaseUpdateSchema, SceneCaseUploadSchema, type SceneCaseDraft, type SceneCaseUpdate } from 'shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { SceneCaseFilesService } from './scene-case-files.service';
import { SceneCaseService } from './scene-case.service';

type AdminRequest = Request & { user: { id: string } };
const idPipe = new ZodValidationPipe(SceneCaseIdSchema);

@ApiTags('Scene Cases')
@Controller('scene-cases')
export class SceneCaseController {
  constructor(private readonly cases: SceneCaseService, private readonly files: SceneCaseFilesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '列出已发布案例' })
  @ApiResponse({ status: 200 })
  list() { return this.cases.publicList(); }

  @Get(':id/video/:assetId')
  @ApiOperation({ summary: '播放已发布视频，支持 Range' })
  @ApiResponse({ status: 206, description: '视频片段' })
  async video(@Param('id', idPipe) id: string, @Param('assetId', idPipe) assetId: string, @Req() req: Request, @Res() res: Response) {
    return this.files.send(req, res, await this.cases.publicAsset(id, 'video', assetId), 'video');
  }

  @Get(':id/cover/:assetId')
  @ApiOperation({ summary: '读取已发布案例封面' })
  @ApiResponse({ status: 200 })
  async cover(@Param('id', idPipe) id: string, @Param('assetId', idPipe) assetId: string, @Req() req: Request, @Res() res: Response) {
    return this.files.send(req, res, await this.cases.publicAsset(id, 'cover', assetId), 'cover');
  }
}

@ApiTags('Admin Scene Cases')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin/scene-cases')
export class SceneCaseAdminController {
  constructor(private readonly cases: SceneCaseService, private readonly files: SceneCaseFilesService) {}

  @Get()
  @ApiOperation({ summary: '列出案例、分类和上传限制' })
  @ApiResponse({ status: 200 })
  list() { return this.cases.adminList(); }

  @Post('assets')
  @ApiConsumes('video/mp4', 'image/png', 'image/jpeg', 'image/webp')
  @ApiOperation({ summary: '流式上传一个案例文件，返回处理任务' })
  @ApiResponse({ status: 201 })
  @ApiResponse({ status: 413 })
  @ApiResponse({ status: 429 })
  upload(@Query(new ZodValidationPipe(SceneCaseUploadSchema)) query: { kind: 'video' | 'cover' }, @Req() req: AdminRequest) {
    return this.cases.upload(req.user.id, query.kind, req);
  }

  @Get('assets/:id')
  @ApiOperation({ summary: '读取案例文件处理状态' })
  @ApiResponse({ status: 200 })
  asset(@Param('id', idPipe) id: string) { return this.cases.asset(id); }

  @Get('assets/:id/video')
  @ApiOperation({ summary: '预览草稿视频' })
  @ApiResponse({ status: 200 })
  async video(@Param('id', idPipe) id: string, @Req() req: Request, @Res() res: Response) {
    return this.files.send(req, res, await this.cases.previewAsset(id, 'video'), 'video');
  }

  @Get('assets/:id/cover')
  @ApiOperation({ summary: '预览草稿封面' })
  @ApiResponse({ status: 200 })
  async cover(@Param('id', idPipe) id: string, @Req() req: Request, @Res() res: Response) {
    return this.files.send(req, res, await this.cases.previewAsset(id, 'cover'), 'cover');
  }

  @Post()
  @ApiOperation({ summary: '创建案例草稿' })
  @ApiResponse({ status: 201 })
  create(@Body(new ZodValidationPipe(SceneCaseDraftSchema)) draft: SceneCaseDraft, @Req() req: AdminRequest) {
    return this.cases.save(req.user.id, draft);
  }

  @Patch(':id')
  @ApiOperation({ summary: '编辑草稿，保留已发布版本' })
  @ApiResponse({ status: 200 })
  update(@Param('id', idPipe) id: string, @Body(new ZodValidationPipe(SceneCaseUpdateSchema)) dto: SceneCaseUpdate, @Req() req: AdminRequest) {
    const { revision, ...draft } = dto;
    return this.cases.save(req.user.id, draft, id, revision);
  }

  @Post(':id/publish')
  @HttpCode(204)
  @ApiOperation({ summary: '发布当前案例草稿' })
  @ApiResponse({ status: 204 })
  publish(@Param('id', idPipe) id: string, @Body(new ZodValidationPipe(SceneCaseRevisionSchema)) dto: { revision: number }, @Req() req: AdminRequest) {
    return this.cases.publish(id, dto.revision, req.user.id);
  }

  @Post(':id/unpublish')
  @HttpCode(204)
  @ApiOperation({ summary: '下架案例，关闭公开播放' })
  @ApiResponse({ status: 204 })
  unpublish(@Param('id', idPipe) id: string, @Body(new ZodValidationPipe(SceneCaseRevisionSchema)) dto: { revision: number }, @Req() req: AdminRequest) {
    return this.cases.unpublish(id, dto.revision, req.user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '删除未发布案例' })
  @ApiResponse({ status: 204 })
  delete(@Param('id', idPipe) id: string, @Query(new ZodValidationPipe(SceneCaseDeleteSchema)) dto: { revision: number }) {
    return this.cases.delete(id, dto.revision);
  }
}
