import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { errorMessage, exceptionDetails } from '../../common/errors/error-diagnostics';
import { UpstreamHttpException } from '../../common/errors/upstream-http.exception';

export function computeJobSetting(config: ConfigService | undefined, name: string, fallback: number, maximum: number): number {
  const raw = config?.get<string | number>(name);
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isSafeInteger(value) && value > 0 && value <= maximum ? value : fallback;
}

export function computeNextRun(delayMs: number, now = Date.now()): Date {
  const timestamp = now + delayMs;
  if (!Number.isSafeInteger(delayMs) || delayMs < 0 || timestamp > 8_640_000_000_000_000) {
    throw new ServiceUnavailableException({ code: 'COMPUTE_CONTRACT_INVALID', message: '算力账单等待时间无效' });
  }
  return new Date(timestamp);
}

export function computePollDelay(attempts: number, config?: ConfigService): number {
  const initial = computeJobSetting(config, 'COMPUTE_FEE_POLL_BASE_MS', 5000, 60000);
  return Math.min(60000, initial * 2 ** Math.min(attempts, 6));
}

const blockedCodes = new Set(['MODE_NOT_ENABLED', 'ENTERPRISE_UNAVAILABLE', 'LOCAL_DECISION_NOT_READY', 'IDEMPOTENCY_CONFLICT',
  'INVALID_SERVICE_SIGNATURE', 'INVALID_SERVICE_AUTH', 'SEP_INTEGRATION_DISABLED', 'COMPUTE_CREDENTIAL_DELIVERY_INVALID',
  'COMPUTE_IDENTITY_MISMATCH', 'INVALID_ENTERPRISE_IDENTITY', 'ENCRYPTION_KEY_VERSION_MISMATCH',
  'LOCAL_PASSWORD_REQUIRED', 'INVALID_PASSWORD_HASH', 'EMAIL_ALREADY_EXISTS', 'COMPUTE_REGISTRATION_SECRET_UNAVAILABLE',
  'COMPUTE_CONTRACT_INVALID', 'SETTLEMENT_RECEIPT_MISMATCH', 'COMPUTE_FEE_CONTEXT_MISMATCH',
  'SETTLEMENT_MISMATCH', 'DIRECT_EXECUTION_ALREADY_BILLED']);

export function computeJobFailure(error: unknown, attempts: number, fallbackCode: string) {
  const diagnostic = exceptionDetails(error);
  const record = diagnostic && typeof diagnostic === 'object' && !Array.isArray(diagnostic) ? diagnostic : {};
  const nested = record.error && typeof record.error === 'object' && !Array.isArray(record.error) ? record.error : {};
  const rawCode = record.code ?? nested.code ?? record.reason;
  const code = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(rawCode) ? rawCode : fallbackCode;
  const status = error instanceof HttpException ? error.getStatus() : undefined;
  let delay = Math.min(60000, 5000 * 2 ** Math.min(attempts, 6));
  if (error instanceof UpstreamHttpException) {
    const retry = error.diagnosticHeaders['retry-after']?.trim();
    if (retry) {
      const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
      // Never shorten a valid upstream Retry-After, even if it exceeds our backoff ceiling.
      if (Number.isSafeInteger(ms) && ms >= 0 && Date.now() + ms <= 8_640_000_000_000_000) delay = Math.max(delay, ms);
    }
  }
  const message = typeof record.error === 'string' ? errorMessage(record.message) : errorMessage(diagnostic);
  const details = error instanceof UpstreamHttpException
    ? { httpStatus: error.upstreamError.status, body: diagnostic, diagnosticHeaders: error.diagnosticHeaders, ...error.readDiagnostics }
    : diagnostic;
  return { code, diagnostic: details, blocked: blockedCodes.has(code) || [400, 401, 403, 422].includes(status ?? 0),
    message: (message ?? errorMessage(diagnostic) ?? '远端同步失败，请查询原操作').slice(0, 2000), nextRunAt: computeNextRun(delay) };
}

/** Parallel across enterprises, ordered within each enterprise, without claiming queued jobs early. */
export async function runComputeJobs<T extends { enterpriseId: string }>(jobs: readonly T[], concurrency: number,
  process: (job: T) => Promise<void>): Promise<void> {
  const groups = new Map<string, T[]>();
  for (const job of jobs) {
    const group = groups.get(job.enterpriseId) ?? [];
    group.push(job);
    groups.set(job.enterpriseId, group);
  }
  const pending = [...groups.values()];
  const errors: unknown[] = [];
  async function work() {
    for (let group = pending.shift(); group; group = pending.shift()) {
      const job = group.shift()!;
      try { await process(job); } catch (error) { errors.push(error); }
      if (group.length) pending.push(group);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, work));
  // Wait for every owner before releasing the worker's non-overlap guard.
  if (errors.length) throw errors[0];
}
