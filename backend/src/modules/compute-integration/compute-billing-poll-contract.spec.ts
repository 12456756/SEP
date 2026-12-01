import { ComputeRemoteAdapter } from './compute-remote.adapter';

function billing(status = 'pending') {
  return { contract_version: 1, enterprise_id: 'ent1', execution_id: 'exec1', kind: 'chat', model_id: 'model1',
    compute_request_id: 'request1', provider_request_id: '', task_id: '', execution_status: 'running',
    fee_status: status, resource_version: '1', bill_id: '', bill_version: 0, price_version: 'price1', currency: 'CNY',
    gross_cny: null, exchange_rate: '1', usage: null, settlement_status: 'unsettled', settlement_receipt: null, finalized_at: null };
}

function settlement() {
  return { contract_version: 1, enterprise_id: 'ent1', execution_id: 'exec1', settlement_id: 'settle1', bill_id: 'bill1',
    status: 'committed', currency: 'CNY', charged_paid_cny: '7.000000', recorded_free_cny: '3.000000',
    ledger_entry_id: 'ledger1', sequence: '12', committed_at: new Date().toISOString() };
}

const decision = { enterpriseId: 'ent1', executionId: 'exec1', businessId: 'settle1', remoteAccountId: '123', kind: 'chat' as const,
  billId: 'bill1', billVersion: 1, currency: 'CNY' as const, grossCny: '10.000000', freeCny: '3.000000', paidCny: '7.000000', unpaidCny: '0.000000' };

function settlementRemote(patch: Record<string, unknown> = {}) {
  const receipt = settlement();
  const json = jest.fn().mockImplementation(async (path: string) => path.endsWith('/billing')
    ? { ...billing('final'), bill_id: 'bill1', bill_version: 1, gross_cny: '10.000000', finalized_at: new Date().toISOString(),
      settlement_status: 'committed', settlement_receipt: receipt, ...patch }
    : receipt);
  const remote = new ComputeRemoteAdapter({ json } as any);
  jest.spyOn(remote, 'enterprise').mockResolvedValue({ compute_account_id: 123 } as any);
  return { remote, json, receipt };
}

describe('Compute billing polling contract', () => {
  it('accepts an unchanged compute response without polling hints', async () => {
    const remote = new ComputeRemoteAdapter({ json: jest.fn().mockResolvedValue(billing()) } as any);
    await expect(remote.executionEvidence('ent1', 'exec1', 'chat', 'model1')).resolves.toMatchObject({ fee: { status: 'PENDING' } });
    expect(await remote.executionEvidence('ent1', 'exec1', 'chat')).not.toHaveProperty('nextPollAfterMs');
  });

  it('retains polling hints and the original reconciliation reason', async () => {
    const remote = new ComputeRemoteAdapter({ json: jest.fn().mockResolvedValue({ ...billing('reconciling'),
      next_poll_after_ms: 180000, billing_error: 'Provider fee not confirmed' }) } as any);
    await expect(remote.executionEvidence('ent1', 'exec1', 'chat', 'model1')).resolves.toMatchObject({
      fee: { status: 'RECONCILING' }, nextPollAfterMs: 180000, billingError: 'Provider fee not confirmed',
    });
  });

  it.each([-1, 0.5, '5000', Number.MAX_SAFE_INTEGER + 1])('rejects an invalid polling hint %p', async hint => {
    const remote = new ComputeRemoteAdapter({ json: jest.fn().mockResolvedValue({ ...billing(), next_poll_after_ms: hint }) } as any);
    await expect(remote.executionEvidence('ent1', 'exec1', 'chat')).rejects.toMatchObject({ response: { code: 'COMPUTE_CONTRACT_INVALID' } });
  });

  it('accepts a final zero bill without inferring zero from a pending response', async () => {
    const json = jest.fn().mockResolvedValue({ ...billing('final'), bill_id: 'bill1', bill_version: 1,
      gross_cny: '0.000000', finalized_at: new Date().toISOString(), execution_status: 'failed' });
    const remote = new ComputeRemoteAdapter({ json } as any);
    await expect(remote.executionEvidence('ent1', 'exec1', 'chat')).resolves.toMatchObject({ fee: { status: 'FINAL', grossCny: '0.000000' }, executionStatus: 'failed' });
    json.mockResolvedValue(billing());
    expect((await remote.executionEvidence('ent1', 'exec1', 'chat')).fee).not.toHaveProperty('grossCny');
  });

  it('recovers a committed settlement from billing without submitting it again', async () => {
    const { remote, json } = settlementRemote();
    await expect(remote.settle(decision)).resolves.toMatchObject({ businessId: 'settle1', remoteLedgerId: 'ledger1',
      paidCny: '7.000000', freeCny: '3.000000', remoteSequence: '12' });
    expect(json.mock.calls.map(([path]) => path)).toEqual(['/api/v1/sep/executions/exec1/billing']);
  });

  it('submits the original decision only when the final bill is unsettled', async () => {
    const { remote, json } = settlementRemote({ settlement_status: 'unsettled', settlement_receipt: null });
    await remote.settle(decision);
    expect(json).toHaveBeenLastCalledWith('/api/v1/sep/executions/exec1/settlement', expect.objectContaining({
      method: 'POST', idempotencyKey: 'settle1', body: expect.objectContaining({ settlement_id: 'settle1', gross_cny: '10.000000' }),
    }));
  });

  it.each([{ settlement_id: 'other' }, { charged_paid_cny: '8.000000' }, { recorded_free_cny: '2.000000' }])
  ('refuses a committed receipt that conflicts with the original decision %j', async patch => {
    const { remote, json } = settlementRemote({ settlement_receipt: { ...settlement(), ...patch } });
    await expect(remote.settle(decision)).rejects.toMatchObject({ response: { code: 'SETTLEMENT_RECEIPT_MISMATCH' } });
    expect(json).toHaveBeenCalledTimes(1);
  });

  it('rejects a committed settlement on a nonfinal fee', async () => {
    const { remote } = settlementRemote({ ...billing(), settlement_status: 'committed', settlement_receipt: settlement() });
    await expect(remote.billing('ent1', 'exec1')).rejects.toMatchObject({ response: { code: 'COMPUTE_CONTRACT_INVALID' } });
  });
});
