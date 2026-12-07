import { ComputeSpendingPolicyService } from './compute-spending-policy.service';
import { ComputeAccountingService } from './compute-accounting.service';
import { Decimal } from '@prisma/client/runtime/library';

function syncingEnterprise() {
  const event = { enterpriseId: 'ent1', status: 'RECEIVED', outstandingCny: new Decimal(0) };
  const db: any = {
    // A normal received event has no confirmed shortfall. A status-only
    // predicate would incorrectly count it as a blocker.
    computeBalanceEvent: {
      count: jest.fn(async ({ where }) => {
        if (where.enterpriseId !== event.enterpriseId) return 0;
        const matches = (filter: any) => (!filter.status || filter.status === event.status)
          && (!filter.outstandingCny || event.outstandingCny.gt(filter.outstandingCny.gt));
        return Number(matches(where) && (!where.OR || where.OR.some(matches)));
      }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { outstandingCny: null } }),
    },
    computeIntegrationSettlement: {
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { unpaidCny: null, paidCny: new Decimal(2) } }),
    },
    computeIntegrationJob: { count: jest.fn().mockResolvedValue(0) },
    enterpriseWallet: { findUnique: jest.fn().mockResolvedValue({ computeReservedCNY: new Decimal(100) }) },
    memberAllowanceTopUp: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCNY: new Decimal(10), consumedCNY: new Decimal(0) } }) },
    computeBalanceSyncState: { findUnique: jest.fn().mockResolvedValue(null) },
    enterpriseComputeBinding: { findUnique: jest.fn().mockResolvedValue({ status: 'READY', remoteAccountId: 'account1' }) },
    enterpriseComputeCredential: { findFirst: jest.fn().mockResolvedValue({ version: 1 }) },
    computeIntegrationExecution: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }) => ({ id: 'execution1', ...data })),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'ACTIVE' }]),
  };
  db.$transaction = jest.fn(fn => fn(db));
  return { db, policy: new ComputeSpendingPolicyService(db) };
}

describe('Enterprise spending gate', () => {
  it.each(['event','local','remote'] as const)('pauses new executions for confirmed %s debt', async kind => {
    const db: any = {
      computeBalanceEvent: { count: jest.fn().mockResolvedValue(kind === 'event' ? 1 : 0) },
      computeIntegrationSettlement: { count: jest.fn().mockResolvedValue(kind === 'local' ? 1 : 0) },
      computeIntegrationJob: { count: jest.fn().mockResolvedValue(kind === 'remote' ? 1 : 0) },
    };
    await expect(new ComputeSpendingPolicyService(db).assertCanSpend(db, 'ent1'))
      .rejects.toMatchObject({ response: { code: 'COMPUTE_BILL_OUTSTANDING', accounting_status: 'pending' } });
    expect(db.computeIntegrationJob.count.mock.calls[0][0].where.status).toEqual({ not: 'SUCCEEDED' });
  });
  it('allows generation again once the original debt is resolved', async () => {
    const db: any = { computeBalanceEvent: { count: jest.fn().mockResolvedValue(0) },
      computeIntegrationSettlement: { count: jest.fn().mockResolvedValue(0) }, computeIntegrationJob: { count: jest.fn().mockResolvedValue(0) } };
    await expect(new ComputeSpendingPolicyService(db).assertCanSpend(db, 'ent1')).resolves.toBeUndefined();
  });

  it.each(['chat', 'image', 'video'] as const)('allows a new %s execution while ordinary balance events are syncing', async kind => {
    const { db, policy } = syncingEnterprise();
    const accounting = new ComputeAccountingService(db, policy);

    await expect(accounting.createExecution({ enterpriseId: 'ent1', kind, sourceRef: 'new-request', credentialId: 'key1' }))
      .resolves.toMatchObject({ id: 'execution1', kind });
    expect(db.computeIntegrationExecution.create).toHaveBeenCalledTimes(1);
  });

  it('does not show generation as paused while balance events and normal settlements are syncing', async () => {
    const { policy } = syncingEnterprise();

    await expect(policy.summary('ent1')).resolves.toMatchObject({
      generationPaused: false, totalBalanceCny: '110.000000', pendingSettlementCny: '2.000000', syncShortfallCny: '0.000000',
    });
  });
});
