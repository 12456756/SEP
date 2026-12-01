import { Decimal } from '@prisma/client/runtime/library';
import { EmployeeDiscountSchema } from 'shared';
import { assertEmployeeAmount, describeEmployeeDiscount, employeePrice } from './employee-discount';

const now = new Date('2026-12-01T12:00:00Z');
const free = { percent: 0, startsAt: '2026-12-01T11:00:00.000Z', endsAt: '2026-12-01T13:00:00.000Z' };

describe('employee free discount', () => {
  it('accepts zero as an explicit discount and retains it when reading the configuration', () => {
    expect(EmployeeDiscountSchema.parse(free)).toEqual(free);
    expect(describeEmployeeDiscount({ employeeDiscountPercent: 0,
      employeeDiscountStartsAt: new Date(free.startsAt), employeeDiscountEndsAt: new Date(free.endsAt) })).toEqual(free);
  });

  it.each([-5, 1, 2.5, 100])('rejects an unsupported discount %s', percent => {
    expect(EmployeeDiscountSchema.safeParse({ ...free, percent }).success).toBe(false);
  });

  it.each([1, 12, 24])('prices a %s-month free subscription at exactly zero', months => {
    const price = employeePrice(new Decimal(1000), months, free, now, false);
    expect(price.unitPrice.toNumber()).toBe(0);
    expect(price.amount.toNumber()).toBe(0);
    expect(price.discount).toEqual(free);
  });

  it.each([
    { rule: { ...free, startsAt: '2026-12-01T12:01:00Z' }, subscribed: false },
    { rule: { ...free, endsAt: now.toISOString() }, subscribed: false },
    { rule: free, subscribed: true },
    { rule: null, subscribed: false },
  ])('keeps the original price outside an eligible first subscription: %j', ({ rule, subscribed }) => {
    const price = employeePrice(new Decimal(1000), 12, rule, now, subscribed);
    expect(price.amount.toNumber()).toBe(1000);
    expect(price.discount).toBeNull();
  });

  it('retains the one-cent minimum for a nonzero discount', () => {
    const price = employeePrice(new Decimal('0.01'), 1, { ...free, percent: 5 }, now, false);
    expect(price.unitPrice.toFixed(2)).toBe('0.01');
    expect(price.amount.toFixed(2)).toBe('0.01');
  });

  it('requires an explicit zero confirmation and rejects stale free prices', () => {
    expect(() => assertEmployeeAmount(new Decimal(0), 0, true)).not.toThrow();
    expect(() => assertEmployeeAmount(new Decimal(0), undefined, true)).toThrow();
    expect(() => assertEmployeeAmount(new Decimal(1000), 0)).toThrow();
  });
});
