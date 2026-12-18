// Only model inputs and the already sealed, workspace-bound Bella account cross this boundary.
import { z } from 'zod';

export const primary = 'glm-5.3-flash';
export const fallback = 'deepseek-v4.1-flash';

const text = { system: z.string(), prompt: z.string().min(1) };
const account = z.object({
  id: z.string().regex(/^[0-9a-f]{64}$/),
  sealed: z.string().min(40).max(16_384).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

export const meetingJob = z.discriminatedUnion('model', [
  z.object({ ...text, model: z.literal(primary), account: account.nullable() }).strict(),
  z.object({
    ...text, model: z.literal(fallback), archiveBatchId: z.string().min(1),
    switchedBy: z.enum(['429', '529']),
  }).strict(),
]);

const tokens = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0);
export const meetingUsage = z.object({
  input_tokens: tokens, output_tokens: tokens, cache_read_input_tokens: tokens, cache_creation_input_tokens: tokens,
});
// Normalize away vendor-specific counters and private fields. Only the observed model name crosses.
const observedModel = z.union([
  z.object({ [primary]: z.object({}).strict() }).strict(),
  z.object({ [fallback]: z.object({}).strict() }).strict(),
]);
export const meetingReceipt = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true), content: z.string().min(1), modelUsage: observedModel,
    usage: meetingUsage.strict(),
  }).strict(),
  z.object({ ok: z.literal(false), reason: z.enum(['429', '529', 'quota', 'empty', 'failed']) }).strict(),
]);

export type MeetingJob = z.infer<typeof meetingJob>;
export type MeetingReceipt = z.infer<typeof meetingReceipt>;
