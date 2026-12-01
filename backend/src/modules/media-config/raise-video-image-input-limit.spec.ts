import { ConflictException } from '@nestjs/common';
import { raiseVideoImageInputLimit } from '../../../prisma/raise-video-image-input-limit';

function fixture() {
  const rows = [
    { profileId: 'legacy', configVersion: 'cfg_old', capabilities: { maxInputBytes: 10 * 1024 * 1024, maxReferenceCount: 9 } },
    { profileId: 'custom', configVersion: 'cfg_custom', capabilities: { maxInputBytes: 2 * 1024 * 1024 } },
    { profileId: 'updated', configVersion: 'cfg_new', capabilities: { maxInputBytes: 16 * 1024 * 1024 } },
  ];
  const model = { findMany: jest.fn(async () => rows), updateMany: jest.fn(async ({ where, data }) => {
    const row = rows.find(item => item.profileId === where.profileId)!;
    Object.assign(row, data);
    return { count: 1 };
  }) };
  const prisma = { $transaction: jest.fn(fn => fn({ mediaModelProfile: model })) };
  return { prisma, rows, model };
}

it('previews legacy video limits without writing', async () => {
  const f = fixture();
  expect(await raiseVideoImageInputLimit(f.prisma as any)).toMatchObject({ mode: 'dry-run', profileIds: ['legacy'] });
  expect(f.model.updateMany).not.toHaveBeenCalled();
});

it('updates only the former default, preserves other capabilities and is idempotent', async () => {
  const f = fixture();
  await raiseVideoImageInputLimit(f.prisma as any, true);
  expect(f.rows[0]).toMatchObject({ capabilities: { maxInputBytes: 16 * 1024 * 1024, maxReferenceCount: 9 },
    configVersion: expect.stringMatching(/^cfg_/), profileId: 'legacy' });
  expect(f.rows[0].configVersion).not.toBe('cfg_old');
  expect(f.rows[1].capabilities.maxInputBytes).toBe(2 * 1024 * 1024);
  expect((await raiseVideoImageInputLimit(f.prisma as any, true)).profileIds).toEqual([]);
  expect(f.model.updateMany).toHaveBeenCalledTimes(1);
});

it('rejects concurrent configuration changes', async () => {
  const f = fixture();
  f.model.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(raiseVideoImageInputLimit(f.prisma as any, true)).rejects.toBeInstanceOf(ConflictException);
});
