import { z } from 'zod';
import type { DatabaseAdapter } from '../types.js';

const hook = z.string().trim().refine(value => /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-f0-9-]{36}$/i.test(value), '请填写有效的飞书群机器人 webhook');
const origin = z.string().url().refine(value => {
  const u = new URL(value);
  return u.protocol === 'https:' && !u.username && !u.password && !u.hash && !u.search && u.pathname === '/';
}, '详情站点须为 HTTPS 站点根地址');
const schema = z.object({ revision: z.number().int().min(0), enabled: z.boolean(),
  webhookUrl: hook.optional(), label: z.string().trim().min(1).max(80), publicBaseUrl: origin }).strict();
export const parsePushInput = (input: unknown) => schema.parse(input);
export interface PushSettingsRow {
  workspace_id: string; enabled: boolean; webhook_url: string; public_base_url: string;
  label: string; revision: number; activated_at?: string | Date; confirmed_by?: string;
}
export class PushError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export function publicPushSettings(row?: PushSettingsRow) {
  return { enabled: row?.enabled ?? false, configured: Boolean(row?.webhook_url), revision: row?.revision ?? 0,
    label: row?.label ?? '会议解析通知', publicBaseUrl: row?.public_base_url ?? 'https://mf.renos.life',
    destination: row?.webhook_url ? '飞书群机器人（已配置）' : null };
}
export async function readPushSettings(db: DatabaseAdapter, ws: string) {
  return (await db.query('SELECT * FROM mn_workspace_push_settings WHERE workspace_id=$1', [ws])).rows[0] as PushSettingsRow | undefined;
}
/** Caller supplies a workspace transaction. Lock workspace to serialize initial creation too. */
export async function savePushSettings(db: DatabaseAdapter, ws: string, actor: string, raw: unknown) {
  const input = parsePushInput(raw);
  await db.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [ws]);
  const old = await readPushSettings(db, ws);
  if ((old?.revision ?? 0) !== input.revision) throw new PushError(409, '推送配置已变更，请刷新后重试');
  const url = input.webhookUrl ?? old?.webhook_url ?? '';
  if (input.enabled && !url) throw new PushError(400, '启用前请配置飞书 webhook');
  if (url) hook.parse(url);
  await db.query(`INSERT INTO mn_workspace_push_settings(workspace_id,enabled,webhook_url,public_base_url,label,confirmed_by)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id) DO UPDATE SET enabled=EXCLUDED.enabled,
    webhook_url=EXCLUDED.webhook_url,public_base_url=EXCLUDED.public_base_url,label=EXCLUDED.label,
    activated_at=CASE WHEN NOT mn_workspace_push_settings.enabled OR mn_workspace_push_settings.webhook_url<>EXCLUDED.webhook_url THEN now() ELSE mn_workspace_push_settings.activated_at END,
    revision=mn_workspace_push_settings.revision+1,confirmed_by=EXCLUDED.confirmed_by,confirmed_at=now(),updated_at=now()`,
  [ws,input.enabled,url,new URL(input.publicBaseUrl).origin,input.label,actor]);
  return publicPushSettings(await readPushSettings(db, ws));
}
export async function readPushHistory(db: DatabaseAdapter, ws: string) {
  return (await db.query(`SELECT id,meeting_id AS "meetingId",run_id AS "runId",purpose,state,error_code AS "errorCode",
    created_at AS "createdAt",finished_at AS "finishedAt" FROM mn_workspace_push_deliveries WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 10`, [ws])).rows;
}
