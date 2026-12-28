import { z } from 'zod';

/** `config.yaml` under the Ando home. */
export const ConfigSchema = z.strictObject({
  schema_version: z.literal(1),
  max_concurrent_sessions: z.number().int().min(1).default(3),
  worker_idle_timeout_seconds: z.number().int().min(0).default(900),
  default_harness: z.enum(['claude-code', 'fake']).default('claude-code'),
});

export type AndoConfig = z.infer<typeof ConfigSchema>;
