import { z } from 'zod';

const pageSchema = z.coerce.number().int().min(1).default(1);
const limitSchema = z.coerce.number().int().min(1).max(100).default(20);

export const StandaloneSkillCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).default(''),
});

export const StandaloneSkillUpdateSchema = StandaloneSkillCreateSchema.extend({
  expectedRevision: z.coerce.number().int().min(1),
});

export const StandaloneSkillSubmitSchema = z.object({
  expectedRevision: z.number().int().min(1),
});

export const StandaloneSkillAdoptSchema = z.object({
  expectedRevision: z.number().int().min(1),
});

export const StandaloneSkillStatusSchema = z.enum(['SAVED_NOT_SUBMITTED', 'SUBMITTED']);

export const StandaloneSkillListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: StandaloneSkillStatusSchema.optional(),
  adoption: z.enum(['PENDING', 'ADOPTED']).optional(),
  page: pageSchema,
  limit: limitSchema,
});

export const AdminStandaloneSkillListQuerySchema = StandaloneSkillListQuerySchema.extend({
  enterpriseId: z.string().trim().min(1).optional(),
});

export const StandaloneSkillRevisionListQuerySchema = z.object({
  page: pageSchema,
  limit: limitSchema,
});

export const StandaloneSkillIdempotencyKeySchema = z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/);

export type StandaloneSkillCreate = z.infer<typeof StandaloneSkillCreateSchema>;
export type StandaloneSkillUpdate = z.infer<typeof StandaloneSkillUpdateSchema>;
export type StandaloneSkillSubmit = z.infer<typeof StandaloneSkillSubmitSchema>;
export type StandaloneSkillAdopt = z.infer<typeof StandaloneSkillAdoptSchema>;
export type StandaloneSkillState = z.infer<typeof StandaloneSkillStatusSchema>;
export type StandaloneSkillListQuery = z.infer<typeof StandaloneSkillListQuerySchema>;
export type AdminStandaloneSkillListQuery = z.infer<typeof AdminStandaloneSkillListQuerySchema>;
export type StandaloneSkillRevisionListQuery = z.infer<typeof StandaloneSkillRevisionListQuerySchema>;
