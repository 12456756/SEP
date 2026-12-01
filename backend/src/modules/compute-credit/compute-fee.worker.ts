import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { ComputeRemoteAdapter } from '../compute-integration/compute-remote.adapter';
import { ComputeAccountingService } from '../compute-integration/compute-accounting.service';
import { ComputeCreditService } from './compute-credit.service';
import { exceptionDetails } from '../../common/errors/error-diagnostics';
import { ComputeChatContextSchema } from '../compute-integration/compute-model-transport.service';
import { computeJobFailure, computeJobSetting, computeNextRun, computePollDelay, runComputeJobs } from '../compute-integration/compute-job-scheduling';

@Injectable()
export class ComputeFeeWorker {
  private readonly logger = new Logger(ComputeFeeWorker.name);
  private running = false;
  private recoveringDebt = false;
  constructor(private readonly prisma: PrismaService, private readonly remote: ComputeRemoteAdapter,
    private readonly accounting: ComputeAccountingService, private readonly credit: ComputeCreditService,
    @Optional() private readonly config?: ConfigService) {}

  @Cron('*/1 * * * *')
  async recoverDebt() {
    if (this.recoveringDebt || !this.remote.isConnected()) return;
    this.recoveringDebt = true;
    try { await this.credit.recoverUnpaidSettlements(); } finally { this.recoveringDebt = false; }
  }

  @Cron('*/5 * * * * *')
  async recover() {
    if (this.running || !this.remote.isConnected()) return;
    this.running = true;
    try { await this.recoverFees(); } finally { this.running = false; }
  }

  private async recoverFees() {
    const now = new Date();
    const eligible = { kind: 'FEE', OR: [{ status: 'PENDING' as const, nextRunAt: { lte: now } }, { status: 'RUNNING' as const, leaseUntil: { lte: now } }] };
    const jobs = await this.prisma.computeIntegrationJob.findMany({ where: eligible, orderBy: [{ nextRunAt: 'asc' }, { id: 'asc' }],
      take: computeJobSetting(this.config, 'COMPUTE_FEE_BATCH_SIZE', 100, 1000) });
    const counts = { completed: 0, waiting: 0, reconciling: 0, failed: 0 };
    await runComputeJobs(jobs, computeJobSetting(this.config, 'COMPUTE_FEE_CONCURRENCY', 2, 16), async job => {
      const token = randomUUID();
      const claim = await this.prisma.computeIntegrationJob.updateMany({ where: { ...eligible, id: job.id },
        data: { status: 'RUNNING', leaseToken: token, leaseUntil: new Date(Date.now() + 120000), attempts: { increment: 1 } } });
      if (!claim.count) return;
      const owned = { id: job.id, status: 'RUNNING' as const, leaseToken: token };
      try {
        const original = await this.prisma.computeIntegrationExecution.findUniqueOrThrow({ where: { id: job.businessId.replace(/^fee_/, '') } });
        if (original.enterpriseId !== job.enterpriseId || original.kind !== 'chat') throw new ConflictException({ code: 'COMPUTE_FEE_CONTEXT_MISMATCH', message: '执行关联与费用查询任务不匹配' });
        const parsed = ComputeChatContextSchema.safeParse(original.fundingContext);
        if (!parsed.success) throw new ConflictException({ code: 'COMPUTE_FEE_CONTEXT_MISMATCH', message: '原执行的费用付款上下文无效' });
        const context = parsed.data;
        const { fee, usage, executionStatus, nextPollAfterMs, billingError } = await this.remote.executionEvidence(original.enterpriseId, original.id, 'chat', context.modelId);
        const execution = await this.accounting.recordFee(fee);
        if (execution.feeStatus !== 'FINAL') {
          const nextRunAt = computeNextRun(nextPollAfterMs ?? computePollDelay(job.attempts, this.config));
          const updated = await this.prisma.computeIntegrationJob.updateMany({ where: owned, data: {
            status: 'PENDING', leaseToken: null, leaseUntil: null, nextRunAt,
            lastErrorCode: execution.feeStatus === 'RECONCILING' ? 'COMPUTE_FEE_RECONCILING' : null,
            lastErrorMessage: billingError ? JSON.stringify(exceptionDetails(billingError)).slice(0, 2000) : null,
          } });
          if (updated.count) counts[execution.feeStatus === 'RECONCILING' ? 'reconciling' : 'waiting']++;
          return;
        }
        const parsedUsage = z.object({ input_tokens: z.number().int().min(0).max(2147483647).default(0),
          output_tokens: z.number().int().min(0).max(2147483647).default(0) }).safeParse(usage ?? {});
        if (!parsedUsage.success) throw new ConflictException({ code: 'COMPUTE_CONTRACT_INVALID', message: '最终费用的用量明细无效' });
        const tokens = parsedUsage.data;
        const result = await this.credit.chargeUsage({ enterpriseId: execution.enterpriseId, userId: context.userId,
          subscriptionId: context.subscriptionId, employeeId: context.employeeId, modelId: context.modelId,
          sessionId: context.gatewayId ? 'gateway-execution' : context.sessionId ?? 'compute-execution',
          messageId: context.gatewayId ?? execution.id, inputTokens: tokens.input_tokens, outputTokens: tokens.output_tokens, computeExecutionId: execution.id });
        await this.prisma.$transaction(async tx => {
          const held = await tx.computeIntegrationJob.updateMany({ where: owned,
            data: { status: 'SUCCEEDED', leaseToken: null, leaseUntil: null, lastErrorCode: null, lastErrorMessage: null } });
          if (held.count) await tx.computeIntegrationExecution.update({ where: { id: execution.id }, data: { dispatchStatus: executionStatus.toUpperCase() } });
          if (held.count && context.gatewayId) await tx.gatewayExecution.update({ where: { id: context.gatewayId },
            data: { status: 'SETTLED', usageRecordId: result.usageRecordId, settlementLeaseUntil: null } });
          if (held.count) counts.completed++;
        });
      } catch (error) {
        const failure = computeJobFailure(error, job.attempts, 'FEE_RECONCILIATION_PENDING');
        await this.prisma.computeIntegrationJob.updateMany({ where: owned,
          data: { status: failure.blocked ? 'BLOCKED' : 'PENDING', leaseToken: null, leaseUntil: null, nextRunAt: failure.nextRunAt,
            lastErrorCode: failure.code, lastErrorMessage: JSON.stringify(failure.diagnostic).slice(0, 2000) } });
        counts.failed++;
        this.logger.warn({ event: 'compute_fee_pending', executionId: job.businessId, diagnostic: failure.diagnostic });
      }
    });
    if (jobs.length) this.logger.log({ event: 'compute_fee_batch', scanned: jobs.length, ...counts,
      durationMs: Date.now() - now.getTime(), oldestDueLagMs: Math.max(0, now.getTime() - jobs[0].nextRunAt.getTime()) });
  }
}
