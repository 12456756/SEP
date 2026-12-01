import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

export const employeeDiscountSelect = {
  employeeDiscountPercent: true,
  employeeDiscountStartsAt: true,
  employeeDiscountEndsAt: true,
} satisfies Prisma.EnterpriseSelect;

type DiscountFields = Prisma.EnterpriseGetPayload<{ select: typeof employeeDiscountSelect }>;

export function describeEmployeeDiscount(record: DiscountFields | null) {
  if (record?.employeeDiscountPercent == null || !record.employeeDiscountStartsAt || !record.employeeDiscountEndsAt) return null;
  return { percent: record.employeeDiscountPercent, startsAt: record.employeeDiscountStartsAt.toISOString(),
    endsAt: record.employeeDiscountEndsAt.toISOString() };
}

export async function readEmployeeDiscount(db: Pick<Prisma.TransactionClient, 'enterprise'>, enterpriseId: string) {
  return describeEmployeeDiscount(await db.enterprise.findUnique({
    where: { id: enterpriseId }, select: employeeDiscountSelect,
  }));
}

export function employeePrice(original: Decimal, months: number, rule: Awaited<ReturnType<typeof readEmployeeDiscount>>,
  now: Date, hasSubscription: boolean) {
  const discount = !hasSubscription && original.gt(0) && rule &&
    Date.parse(rule.startsAt) <= now.getTime() && now.getTime() < Date.parse(rule.endsAt) ? rule : null;
  const minimum = discount?.percent === 0 ? '0' : '0.01';
  const unitPrice = discount
    ? Decimal.max(minimum, original.mul(discount.percent).div(100).toDecimalPlaces(2))
    : original;
  const subtotal = unitPrice.mul(months).div(12).toDecimalPlaces(2);
  const amount = discount ? Decimal.max(minimum, subtotal) : subtotal;
  return { unitPrice, amount, discount };
}

export function assertEmployeeAmount(amount: Decimal, expected: number | undefined, discounted = false) {
  if ((expected === undefined && discounted) || (expected !== undefined && !amount.eq(new Decimal(expected)))) {
    throw new ConflictException({
      code: 'EMPLOYEE_PRICE_CHANGED',
      message: '请核对最新员工价格后重新确认',
      currentAmountCNY: amount.toFixed(2),
    });
  }
}

export async function previouslySubscribed(db: Pick<Prisma.TransactionClient, 'subscription'>, enterpriseId: string,
  employeeIds: string[], rule: Awaited<ReturnType<typeof readEmployeeDiscount>>) {
  if (!rule) return new Set<string>();
  const subscriptions = await db.subscription.findMany({
    where: { enterpriseId, employeeId: { in: employeeIds } }, select: { employeeId: true },
  });
  return new Set(subscriptions.map(subscription => subscription.employeeId));
}

export function employeePriceExpiry(now: Date, discounts: Array<{ endsAt: string }>) {
  if (!discounts.length) return null;
  return new Date(Math.min(now.getTime() + 15 * 60_000, ...discounts.map(discount => Date.parse(discount.endsAt))));
}

export function assertEmployeePriceNotExpired(expiresAt: Date | null | undefined) {
  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    throw new ConflictException({ code: 'EMPLOYEE_PRICE_EXPIRED', message: '员工优惠订单已过期，请重新下单' });
  }
}
