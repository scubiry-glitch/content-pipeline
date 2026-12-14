/** 小笺写作的批准口径（模型、目的地、提示词摘要）。不依赖数据库，北京收件箱 worker 也用它核对批准。 */
import { createHash } from 'node:crypto';
import type { MomentWriter } from './claude.js';
import { momentWritingPrompts } from './prompts.js';

export const momentWritingModel = 'glm-5.3-flash';
export const momentWritingDestinations = ['https://bella-openapi.ke.com/v1/messages', 'https://bella-openapi.ke.com/api/anthropic/v1/messages'];
const policy = 'public-full-quote-v2';
export const momentWritingDigest = createHash('sha256')
  .update(JSON.stringify({ policy, model: momentWritingModel, destinations: momentWritingDestinations, prompts: momentWritingPrompts }))
  .digest('hex');

export type WriterTarget = Pick<MomentWriter, 'destination' | 'model'>;

export function writingTargetApproved(env: NodeJS.ProcessEnv, writer: WriterTarget | null): writer is WriterTarget {
  return !!writer && writer.model === momentWritingModel && momentWritingDestinations.includes(writer.destination)
    && env.MOMENTS_WRITING_APPROVAL === momentWritingDigest && !!env.MOMENTS_WRITING_CONFIRMED_BY?.trim();
}
