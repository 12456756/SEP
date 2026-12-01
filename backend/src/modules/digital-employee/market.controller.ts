import { Controller, Get, Header, Param, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DigitalEmployeeService } from './digital-employee.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { EnterpriseContextService } from '../enterprise/enterprise-context.service';

/**
 * 市场路由复用公开员工字段，企业专属价格单独鉴权。
 * 所有员工数据来自 findPublicXxx，企业折扣不会进入公开响应。
 */
@ApiTags('market (public)')
@Controller('market')
export class MarketController {
  constructor(private readonly service: DigitalEmployeeService, private readonly context: EnterpriseContextService) {}

  @Get('enterprise/employees')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiBearerAuth()
  @ApiOperation({ summary: '查看当前企业的市场员工价格' })
  @ApiResponse({ status: 200, description: '当前账号可见的员工价格' })
  @ApiResponse({ status: 401, description: '需要登录' })
  async enterpriseEmployees(@Request() req: { user: { id: string } }, @Query('search') search?: string) {
    const ctx = await this.context.resolveOrNull(req.user.id);
    return this.service.withEnterprisePrices(ctx?.enterpriseId, await this.service.findPublicList(search));
  }

  @Get('enterprise/employees/:id')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  @ApiBearerAuth()
  @ApiOperation({ summary: '查看当前企业的市场员工详情及价格' })
  @ApiResponse({ status: 200, description: '当前账号可见的员工详情及价格' })
  @ApiResponse({ status: 404, description: '员工未上架或不存在' })
  async enterpriseEmployee(@Request() req: { user: { id: string } }, @Param('id') id: string) {
    const ctx = await this.context.resolveOrNull(req.user.id);
    return this.service.withEnterprisePrices(ctx?.enterpriseId, [await this.service.findPublicOne(id)]);
  }

  @Get('employees')
  @ApiOperation({
    summary: '人才市场员工列表（公开，无需登录）',
    description:
      '只返回 APPROVED 员工，且不含 systemPrompt / modelId / maxSteps。' +
      'status 不可由调用方指定。',
  })
  @ApiQuery({ name: 'search', required: false, description: '搜索名称/描述/行业/岗位' })
  @ApiResponse({ status: 200, description: '已上架员工列表' })
  findAll(@Query('search') search?: string) {
    return this.service.findPublicList(search);
  }

  @Get('employees/:id')
  @ApiOperation({ summary: '人才市场员工详情（公开，无需登录）' })
  @ApiParam({ name: 'id', description: '员工模板 ID' })
  @ApiResponse({ status: 200, description: '员工详情' })
  @ApiResponse({ status: 404, description: '不存在或未上架' })
  findOne(@Param('id') id: string) {
    return this.service.findPublicOne(id);
  }
}
