import { z } from 'zod';

export type InputKind = 'permission' | 'question' | 'auth';
export type PermissionPrompt = {
  tool_name: string;
  input: Record<string, unknown>;
  description?: string;
  suggestions: unknown[];
};
export type QuestionPrompt = {
  questions: Array<{
    question: string;
    header: string;
    multiSelect: boolean;
    options: Array<{ label: string; description: string }>;
  }>;
};
export type AuthPrompt = { message: string; instructions: string };

export const InputResponseSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('permission'),
    behavior: z.enum(['allow', 'deny']),
    message: z.string().optional(),
    remember: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('question'),
    answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
    response: z.string().optional(),
  }),
]);
export type InputResponse = z.infer<typeof InputResponseSchema>;

export type InputRequest = {
  id: string;
  session_id: string;
  turn_id: string;
  kind: InputKind;
  native_ref: string;
  status: 'pending' | 'resolved' | 'invalidated';
  prompt: PermissionPrompt | QuestionPrompt | AuthPrompt;
  created_at: string;
  resolved_at: string | null;
  response: InputResponse | null;
  resolved_by: string | null;
  invalidated_reason: string | null;
};
