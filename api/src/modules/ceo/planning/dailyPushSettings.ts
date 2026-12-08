import { z } from 'zod';
import type { DatabaseAdapter } from '../types.js';

export const destinationRef = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const webhook = z
  .string()
  .url()
  .refine((v) => {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash;
  });
const endpoint = z.union([
  z.object({ webhookUrl: webhook }).strict(),
  z.object({ chatId: z.string().trim().min(1).max(160) }).strict(),
]);
const bindings = z.record(z.record(destinationRef, endpoint));
type Address = z.infer<typeof endpoint>;
export type PushRefs = { overrideRef?: string | null; defaultRef?: string | null };
type RequestTarget = { destinationRef?: string | null; webhookUrl?: string | null; chatId?: string | null };
type Source = 'explicit' | 'environment' | 'override' | 'default';
export class DailyPushError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
function signature(value: Address) {
  return 'chatId' in value ? 'chat:' + value.chatId : 'webhook:' + new URL(value.webhookUrl).href;
}

export function boundDestinations(ws: string, raw = process.env.CEO_DAILY_PUSH_BINDINGS) {
  const local = new Map<string, Address>();
  if (!raw) return local;
  let parsed: z.infer<typeof bindings>;
  try {
    parsed = bindings.parse(JSON.parse(raw));
  } catch {
    throw new DailyPushError(503, '日报目的地绑定配置无效');
  }
  const used = new Set<string>();
  for (const [owner, group] of Object.entries(parsed))
    for (const [ref, address] of Object.entries(group)) {
      const key = signature(address);
      if (used.has(key)) throw new DailyPushError(503, '日报目的地存在重复绑定');
      used.add(key);
      if (owner === ws) local.set(ref, address);
    }
  return local;
}
export function resolveDailyDestination(
  local: Map<string, Address>,
  refs: PushRefs,
  request: RequestTarget = {},
  env: RequestTarget = {
    webhookUrl: process.env.CEO_FEISHU_DAILY_WEBHOOK_URL,
    chatId: process.env.CEO_FEISHU_DAILY_CHAT_ID,
  },
) {
  const result = (ref: string | undefined | null, source: Source) => {
    const address = ref && local.get(ref);
    return ref && address ? { ref, source, address } : null;
  };
  const byValue = (value: RequestTarget) =>
    [...local].find(([, a]) =>
      'webhookUrl' in a ? a.webhookUrl === value.webhookUrl : a.chatId === value.chatId,
    )?.[0];
  if (request.destinationRef || request.chatId || request.webhookUrl) {
    if ([request.destinationRef, request.chatId, request.webhookUrl].filter(Boolean).length !== 1)
      throw new DailyPushError(400, '每次只能指定一个目的地');
    const chosen = result(request.destinationRef || byValue(request), 'explicit');
    if (!chosen) throw new DailyPushError(422, '本次指定的目的地未绑定当前工作区');
    return chosen;
  }
  return (
    result(byValue({ webhookUrl: env.webhookUrl }) ?? byValue({ chatId: env.chatId }), 'environment') ??
    result(refs.overrideRef, 'override') ??
    result(refs.defaultRef, 'default')
  );
}
export async function readPushRefs(db: DatabaseAdapter, ws: string): Promise<PushRefs> {
  const row = (await db.query("SELECT settings->'ceoDailyPush' AS refs FROM workspaces WHERE id=$1", [ws]))
    .rows[0];
  const reference = (value: unknown) => {
    const result = destinationRef.safeParse(value);
    return result.success ? result.data : null;
  };
  return { overrideRef: reference(row?.refs?.overrideRef), defaultRef: reference(row?.refs?.defaultRef) };
}
export const refSettings = z
  .object({ overrideRef: destinationRef.nullable(), defaultRef: destinationRef.nullable() })
  .strict();
export async function savePushRefs(
  db: DatabaseAdapter,
  ws: string,
  refs: z.infer<typeof refSettings>,
  local: Map<string, Address>,
) {
  if ([refs.overrideRef, refs.defaultRef].some((ref) => ref && !local.has(ref)))
    throw new DailyPushError(422, '配置引用未绑定当前工作区');
  await db.query(
    `UPDATE workspaces
       SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{ceoDailyPush}',
             (CASE WHEN jsonb_typeof(settings->'ceoDailyPush') = 'object'
                   THEN settings->'ceoDailyPush' ELSE '{}'::jsonb END) || $2::jsonb, true)
       WHERE id = $1::uuid`,
    [ws, JSON.stringify(refs)],
  );
}
