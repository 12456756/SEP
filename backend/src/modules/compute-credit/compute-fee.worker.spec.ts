import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { ComputeFeeWorker } from './compute-fee.worker';
import { UpstreamHttpException } from '../../common/errors/upstream-http.exception';

function setup(status = 'FINAL') {
  const job = { id: 'job1', businessId: 'fee_exec1', enterpriseId: 'ent1', kind: 'FEE', status: 'PENDING', attempts: 0,
    nextRunAt: new Date(Date.now() - 1000), leaseUntil: null, leaseToken: null };
  const execution = { id: 'exec1', enterpriseId: 'ent1', feeStatus: status };
  const db: any = {
    computeIntegrationJob: {
      findMany: jest.fn().mockImplementation(({ where }) => Promise.resolve(
        (job.status === 'PENDING' && job.nextRunAt <= where.OR[0].nextRunAt.lte)
          || (job.status === 'RUNNING' && job.leaseUntil && job.leaseUntil <= where.OR[1].leaseUntil.lte) ? [{ ...job }] : [])),
      updateMany: jest.fn().mockImplementation(({ where, data }) => {
        if (where.status && where.status !== job.status || where.leaseToken && where.leaseToken !== job.leaseToken) return Promise.resolve({ count: 0 });
        Object.assign(job, data, { attempts: data.attempts?.increment ? job.attempts + data.attempts.increment : job.attempts });
        return Promise.resolve({ count: 1 });
      }),
    },
    computeIntegrationExecution: { findUniqueOrThrow: jest.fn().mockResolvedValue({ ...execution, kind: 'chat',
      fundingContext: { userId: 'user1', memberId: 'member1', modelId: 'model1', gatewayId: 'gateway1' } }), update: jest.fn() },
    gatewayExecution: { update: jest.fn() },
  };
  db.$transaction = jest.fn(fn => fn(db));
  const remote: any = { isConnected: () => true, executionEvidence: jest.fn().mockResolvedValue({
    fee: { status, enterpriseId: 'ent1', executionId: 'exec1' }, usage: { input_tokens: 10, output_tokens: 20 }, executionStatus: 'failed',
  }) };
  const accounting: any = { recordFee: jest.fn().mockResolvedValue(execution) };
  const credit: any = { recoverUnpaidSettlements: jest.fn(), chargeUsage: jest.fn().mockResolvedValue({ usageRecordId: 'usage1' }) };
  const config = new ConfigService();
  const worker = new ComputeFeeWorker(db, remote, accounting, credit, config);
  return { db, remote, accounting, credit, worker, job, execution };
}

describe('Compute final-fee recovery', () => {
  it('treats pending as normal waiting and only polls again when due', async () => {
    const f = setup('PENDING');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      await f.worker.recover();
      expect(f.credit.chargeUsage).not.toHaveBeenCalled();
      expect(f.job).toMatchObject({ status: 'PENDING', lastErrorCode: null, lastErrorMessage: null });
      expect(f.job.nextRunAt.getTime()).toBeGreaterThan(Date.now());
      await f.worker.recover();
      expect(f.remote.executionEvidence).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
      f.job.nextRunAt = new Date(0);
      f.execution.feeStatus = 'FINAL';
      await f.worker.recover();
      await f.worker.recover();
      expect(f.job.status).toBe('SUCCEEDED');
      expect(f.credit.chargeUsage).toHaveBeenCalledTimes(1);
      expect(f.remote.executionEvidence.mock.calls.every(([enterpriseId, executionId]) => enterpriseId === 'ent1' && executionId === 'exec1')).toBe(true);
    } finally { warn.mockRestore(); }
  });

  it('honors compute polling instructions without shortening them or losing reconciliation details', async () => {
    const f = setup('RECONCILING');
    f.remote.executionEvidence.mockResolvedValue({ fee: { status: 'RECONCILING' }, nextPollAfterMs: 180000,
      billingError: 'Original provider fee is not yet confirmed', executionStatus: 'unknown' });
    const now = Date.now();
    await f.worker.recover();
    expect(f.job.nextRunAt.getTime()).toBeGreaterThanOrEqual(now + 180000);
    expect(f.job).toMatchObject({ status: 'PENDING', lastErrorCode: 'COMPUTE_FEE_RECONCILING' });
    expect((f.job as any).lastErrorMessage).toContain('Original provider fee is not yet confirmed');
    expect(f.credit.chargeUsage).not.toHaveBeenCalled();
  });

  it('keeps model execution failure separate from accounting completion', async () => {
    const f = setup();
    await f.worker.recover();
    expect(f.credit.chargeUsage).toHaveBeenCalledWith(expect.objectContaining({ computeExecutionId: 'exec1', messageId: 'gateway1' }));
    expect(f.db.computeIntegrationExecution.update).toHaveBeenCalledWith({ where: { id: 'exec1' }, data: { dispatchStatus: 'FAILED' } });
    expect(f.db.gatewayExecution.update).toHaveBeenCalledWith({ where: { id: 'gateway1' },
      data: { status: 'SETTLED', usageRecordId: 'usage1', settlementLeaseUntil: null } });
    expect(f.db.gatewayExecution.update.mock.calls[0][0].data.errorCode).toBeUndefined();
  });

  it('retains a 429 response and its Retry-After without charging or retrying generation', async () => {
    const f = setup();
    f.remote.executionEvidence.mockRejectedValue(new UpstreamHttpException({ status: 429, body: { code: 'RATE_LIMITED', message: 'billing too frequent' } },
      { 'retry-after': '120' }));
    const now = Date.now();
    await f.worker.recover();
    expect(f.job).toMatchObject({ status: 'PENDING', lastErrorCode: 'RATE_LIMITED' });
    expect(f.job.nextRunAt.getTime()).toBeGreaterThanOrEqual(now + 120000);
    expect((f.job as any).lastErrorMessage).toContain('billing too frequent');
    expect(f.credit.chargeUsage).not.toHaveBeenCalled();
  });

  it('does not confirm zero cost for a missing execution and preserves the original lookup task', async () => {
    const f = setup();
    f.remote.executionEvidence.mockRejectedValue(new UpstreamHttpException({ status: 404, body: { code: 'EXECUTION_NOT_FOUND', message: 'not found' } }));
    await f.worker.recover();
    expect(f.job).toMatchObject({ status: 'PENDING', businessId: 'fee_exec1', lastErrorCode: 'EXECUTION_NOT_FOUND' });
    expect(f.accounting.recordFee).not.toHaveBeenCalled();
    expect(f.credit.chargeUsage).not.toHaveBeenCalled();
  });

  it('recovers an expired lease after restart and does not process another owner twice', async () => {
    const f = setup();
    Object.assign(f.job, { status: 'RUNNING', leaseUntil: new Date(0), leaseToken: 'old-owner' });
    await f.worker.recover();
    expect(f.job.status).toBe('SUCCEEDED');
    await f.worker.recover();
    expect(f.credit.chargeUsage).toHaveBeenCalledTimes(1);
  });

  it('does not overlap scans and keeps debt recovery independent of fee processing', async () => {
    const f = setup();
    let release!: () => void;
    f.remote.executionEvidence.mockImplementation(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return { fee: { status: 'FINAL' }, executionStatus: 'completed' };
    });
    const first = f.worker.recover();
    while (!release) await Promise.resolve();
    await f.worker.recover();
    expect(f.db.computeIntegrationJob.findMany).toHaveBeenCalledTimes(1);
    expect(f.credit.recoverUnpaidSettlements).not.toHaveBeenCalled();
    release(); await first;
    await f.worker.recoverDebt();
    expect(f.credit.recoverUnpaidSettlements).toHaveBeenCalledTimes(1);
  });

  it('does not send or charge a task after losing the claim', async () => {
    const f = setup();
    f.db.computeIntegrationJob.updateMany.mockResolvedValue({ count: 0 });
    await f.worker.recover();
    expect(f.remote.executionEvidence).not.toHaveBeenCalled();
    expect(f.credit.chargeUsage).not.toHaveBeenCalled();
  });

  it('blocks invalid final usage without charging or repeatedly polling the malformed bill', async () => {
    const f = setup();
    f.remote.executionEvidence.mockResolvedValue({ fee: { status: 'FINAL' }, usage: { input_tokens: -1 }, executionStatus: 'completed' });
    await f.worker.recover();
    expect(f.job).toMatchObject({ status: 'BLOCKED', lastErrorCode: 'COMPUTE_CONTRACT_INVALID' });
    await f.worker.recover();
    expect(f.remote.executionEvidence).toHaveBeenCalledTimes(1);
    expect(f.credit.chargeUsage).not.toHaveBeenCalled();
  });
});
