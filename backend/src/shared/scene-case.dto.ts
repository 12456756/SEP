import { z } from 'zod';

export const SceneCaseIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const SceneCaseMetadataSchema = z.object({
  title: z.string().trim().min(1, '请填写标题').max(100),
  category: z.string().trim().min(1, '请填写类别').max(50),
  description: z.string().trim().min(1, '请填写简介').max(300),
  sortOrder: z.number().int().min(0).max(999999),
}).strict();
export const SceneCaseDraftSchema = SceneCaseMetadataSchema.extend({
  videoId: SceneCaseIdSchema.nullable(),
  coverId: SceneCaseIdSchema.nullable(),
});
export const SceneCaseUpdateSchema = SceneCaseDraftSchema.extend({ revision: z.number().int().min(0) });
export const SceneCaseRevisionSchema = z.object({ revision: z.number().int().min(0) }).strict();
export const SceneCaseDeleteSchema = z.object({
  revision: z.string().regex(/^\d+$/).transform(Number).pipe(SceneCaseRevisionSchema.shape.revision),
}).strict();
export const SceneCaseUploadSchema = z.object({ kind: z.enum(['video', 'cover']) }).strict();
export type SceneCaseDraft = Required<z.infer<typeof SceneCaseDraftSchema>>;
export type SceneCaseUpdate = Required<z.infer<typeof SceneCaseUpdateSchema>>;
export const SCENE_CASE_DEFAULT_VIDEO_BYTES = 200 * 1024 * 1024;
export const SCENE_CASE_DEFAULT_COVER_BYTES = 10 * 1024 * 1024;
