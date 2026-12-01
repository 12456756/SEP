import { ConfigService } from '@nestjs/config';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { UpstreamHttpException } from '../../common/errors/upstream-http.exception';
import { computeJobFailure, computeJobSetting, computeNextRun, runComputeJobs } from './compute-job-scheduling';

describe('Compute job scheduling', () => {
  it('honors numeric Retry-After beyond the normal backoff ceiling', () => {
    const now = Date.now();
    const error = new UpstreamHttpException({ status: 429, body: { code: 'RATE_LIMITED', message: 'wait for original bill' } }, { 'retry-after': '180' });
    const failure = computeJobFailure(error, 0, 'fallback');
    expect(failure.nextRunAt.getTime()).toBeGreaterThanOrEqual(now + 180000);
    expect(failure).toMatchObject({ code: 'RATE_LIMITED', blocked: false, message: 'wait for original bill' });
  });

  it('honors an HTTP-date Retry-After and ignores malformed hints', () => {
    const at = new Date(Date.now() + 180000).toUTCString();
    const error = (retry: string) => new UpstreamHttpException({ status: 503, body: 'temporarily unavailable' }, { 'retry-after': retry });
    expect(computeJobFailure(error(at), 0, 'fallback').nextRunAt.getTime()).toBeGreaterThanOrEqual(Date.parse(at));
    const now = Date.now();
    expect(computeJobFailure(error('not a date'), 0, 'fallback').nextRunAt.getTime()).toBeLessThan(now + 10000);
  });

  it('blocks authentication and mismatched receipts while preserving their diagnostics', () => {
    expect(computeJobFailure(new UnauthorizedException('invalid signature'), 0, 'AUTH_REJECTED')).toMatchObject({ blocked: true, message: 'invalid signature' });
    expect(computeJobFailure(new ConflictException({ code: 'SETTLEMENT_RECEIPT_MISMATCH', message: 'original amount differs' }), 0, 'fallback'))
      .toMatchObject({ blocked: true, code: 'SETTLEMENT_RECEIPT_MISMATCH', message: 'original amount differs' });
  });

  it.each(['IDEMPOTENCY_CONFLICT', 'SETTLEMENT_MISMATCH', 'DIRECT_EXECUTION_ALREADY_BILLED'])
  ('blocks deterministic settlement conflicts without changing the original operation: %s', code => {
    const error = new UpstreamHttpException({ status: 409, body: { error: { code, message: 'original settlement conflicts' } } });
    expect(computeJobFailure(error, 0, 'fallback')).toMatchObject({ blocked: true, code });
  });

  it('validates configured processing bounds and rejects unrepresentable poll dates', () => {
    const config = new ConfigService({ workers: '4', bad: 'Infinity', huge: '1000' });
    expect(computeJobSetting(config, 'workers', 2, 16)).toBe(4);
    expect(computeJobSetting(config, 'bad', 2, 16)).toBe(2);
    expect(computeJobSetting(config, 'huge', 2, 16)).toBe(2);
    expect(() => computeNextRun(Number.MAX_SAFE_INTEGER)).toThrow('等待时间');
  });

  it('bounds concurrency, preserves enterprise ordering and continues after a failed task', async () => {
    const jobs = [{ enterpriseId: 'a', id: 'a1' }, { enterpriseId: 'a', id: 'a2' },
      { enterpriseId: 'b', id: 'b1' }, { enterpriseId: 'c', id: 'c1' }];
    let active = 0, maximum = 0;
    const busy = new Set<string>(), finished: string[] = [];
    await expect(runComputeJobs(jobs, 2, async job => {
      expect(busy.has(job.enterpriseId)).toBe(false);
      busy.add(job.enterpriseId);
      maximum = Math.max(maximum, ++active);
      await Promise.resolve();
      if (job.id === 'a2') expect(finished).toContain('a1');
      busy.delete(job.enterpriseId); active--; finished.push(job.id);
      if (job.id === 'a1') throw new ConflictException('first task failed');
    })).rejects.toThrow('first task failed');
    expect(maximum).toBe(2);
    expect(active).toBe(0);
    expect(finished.sort()).toEqual(['a1', 'a2', 'b1', 'c1']);
  });
});
