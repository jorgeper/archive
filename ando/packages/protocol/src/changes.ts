import { z } from 'zod';

export const ChangeKindSchema = z.enum(['agent', 'skill', 'mcp', 'session']);
export const ChangeOpSchema = z.enum(['created', 'updated', 'deleted']);
export const ChangeSchema = z.strictObject({
  kind: ChangeKindSchema,
  op: ChangeOpSchema,
  id: z.string().nullable(),
  name: z.string(),
  ts: z.string(),
});
export type ChangeKind = z.infer<typeof ChangeKindSchema>;
export type ChangeOp = z.infer<typeof ChangeOpSchema>;
export type Change = z.infer<typeof ChangeSchema>;
