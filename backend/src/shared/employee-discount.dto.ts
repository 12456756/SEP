import { z } from 'zod';

export const EMPLOYEE_DISCOUNT_OPTIONS = Array.from({ length: 19 }, (_, index) => 5 * (index + 1));
export const EmployeeDiscountSchema = z.object({
  percent: z.number().int().refine(value => EMPLOYEE_DISCOUNT_OPTIONS.includes(value), '请选择列表中的折扣'),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
}).strict().refine(value => Date.parse(value.endsAt) > Date.parse(value.startsAt), {
  path: ['endsAt'],
  message: '到期时间必须晚于生效时间',
});
export const UpdateEmployeeDiscountSchema = z.object({
  discount: EmployeeDiscountSchema.nullable(),
}).strict();
export const ExpectedEmployeeAmountSchema = z.number().finite().nonnegative().max(9_999_999_999.99);
export const ApproveEmployeeSubscriptionSchema = z.object({
  approvedDays: z.number().int().min(1).optional(),
  reviewNote: z.string().optional(),
  expectedAmountCNY: ExpectedEmployeeAmountSchema.optional(),
}).strict();

export type EmployeeDiscount = z.infer<typeof EmployeeDiscountSchema>;
export type UpdateEmployeeDiscount = z.infer<typeof UpdateEmployeeDiscountSchema>;
