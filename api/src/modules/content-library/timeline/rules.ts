import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { StorylineQueryClient } from '../storylines/repository.js';

const words = z
  .array(z.string().trim().min(1).max(200))
  .max(100)
  .transform((values) => [...new Set(values)].sort());
export const ruleInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    type: z.enum(['group-keyword', 'cross-group-keyword']),
    keywords: words,
    groupIds: words,
    enabled: z.boolean(),
  })
  .strict()
  .refine(
    (r) =>
      r.keywords.length > 0 && (r.type === 'group-keyword' ? r.groupIds.length > 0 : r.groupIds.length === 0),
    '请选择规则的群与关键词',
  );
type Input = z.infer<typeof ruleInput>;
type RecordData = Input & { revision: number; createdAt: string; updatedAt: string };
export type SavedRule = RecordData & { id: string };

export async function ruleStorageReady(db: StorylineQueryClient): Promise<boolean> {
  const result =
    await db.query(`SELECT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('content_dashboard_config')
    AND conname='content_dashboard_config_kind_check' AND convalidated
    AND strpos(pg_get_constraintdef(oid),quote_literal('timeline_rule'))>0) AS ready`);
  return result.rows[0].ready;
}
export async function rulesForWorkspace(db: StorylineQueryClient, ws: string): Promise<SavedRule[]> {
  const result = await db.query(
    "SELECT external_id,data FROM content_dashboard_config WHERE workspace_id=$1 AND kind='timeline_rule' ORDER BY external_id",
    [ws],
  );
  return result.rows.map((r) => ({ ...r.data, id: r.external_id }));
}
function conflict(message: string) {
  return Object.assign(new Error(message), { statusCode: 409 });
}

/** Serialize creation as well as edits to an existing rule. Each caller owns its transaction. */
export async function changeRule(
  db: StorylineQueryClient,
  ws: string,
  id: string,
  revision: number,
  input: Input | null,
) {
  if (!(await ruleStorageReady(db))) throw conflict('当前库尚未启用时间链规则编辑');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    JSON.stringify(['timeline_rule', ws, id]),
  ]);
  const prior = (
    await db.query(
      "SELECT data FROM content_dashboard_config WHERE workspace_id=$1 AND kind='timeline_rule' AND external_id=$2 FOR UPDATE",
      [ws, id],
    )
  ).rows[0]?.data as RecordData | undefined;
  if (!prior && (!input || revision > 0)) return undefined;
  if (input && prior && (prior.revision === revision || prior.revision === revision + 1)) {
    const { revision: _version, createdAt: _created, updatedAt: _updated, ...saved } = prior;
    if (isDeepStrictEqual(saved, input)) return { ...prior, id };
  }
  if ((prior?.revision ?? 0) !== revision) throw conflict('规则已更新，请重新读取');
  if (!input) {
    await db.query(
      "DELETE FROM content_dashboard_config WHERE workspace_id=$1 AND kind='timeline_rule' AND external_id=$2",
      [ws, id],
    );
    return { id, deleted: true as const };
  }
  const now = new Date().toISOString();
  const data: RecordData = {
    ...input,
    revision: revision + 1,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
  };
  await db.query(
    `INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'timeline_rule',$2,$3)
    ON CONFLICT(workspace_id,kind,external_id) DO UPDATE SET data=EXCLUDED.data`,
    [ws, id, data],
  );
  return { ...data, id };
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
export function matchingRules(rules: SavedRule[], group: string | null, fields: string[]): string[] {
  const text = normalize(fields.join('\n'));
  return rules
    .filter(
      (r) =>
        r.enabled &&
        (r.type === 'cross-group-keyword' || (!!group && r.groupIds.includes(group))) &&
        r.keywords.some((k) => text.includes(normalize(k))),
    )
    .map((r) => r.id);
}
