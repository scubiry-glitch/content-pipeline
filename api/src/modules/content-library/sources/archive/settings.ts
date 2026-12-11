// ADR-006 P6.2：文档归档设置。全局一行（content_archive_settings），每次保存记一行历史。
// 读方：archive-import（来源 → 工作区、暂缓名单、密级升级理由）、archive-ingest-local（抽取间隔），
// P6.3 自动发布、P6.4 文档分析各自读对应字段。
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { ArchiveDomain } from './document.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/, '文件指纹须为 64 位小写十六进制');
const slug = z.string().trim().min(1).max(64);

export const archiveSettingsSchema = z
  .object({
    /** 归档来源 → 目的工作区 slug */
    workspaces: z.object({ '98wiki': slug, '99wiki': slug, 'public-affairs': slug.optional() }).strict(),
    /** 抽取时识别出这些密级理由的文件按「机密」入库，其余有理由的按「内部」 */
    secretReasons: z.array(z.string().trim().min(1).max(20)).max(20),
    autoPublish: z
      .object({ enabled: z.boolean(), minSignalTier: z.enum(['low', 'medium', 'high']) })
      .strict(),
    /** 正文开头与已导入会议一致的文件自动暂缓，不当文档重复导入 */
    autoHoldMeetingFiles: z.boolean(),
    /** 人工暂缓：这些文件不导入知识库 */
    holds: z
      .array(z.object({ sha256: sha, note: z.string().trim().max(200).default('') }).strict())
      .max(5000)
      .refine((h) => new Set(h.map((x) => x.sha256)).size === h.length, '暂缓名单里有重复的文件指纹'),
    ingestIntervalMinutes: z.number().int().min(15).max(1440),
    enrichment: z
      .object({
        enabled: z.boolean(),
        dailyAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式为 HH:MM'),
        maxPerRun: z.number().int().min(1).max(1000),
      })
      .strict(),
  })
  .strict();

export type ArchiveSettings = z.output<typeof archiveSettingsSchema>;

export function configuredArchiveTargets(settings: ArchiveSettings): [ArchiveDomain, string][] {
  return Object.entries(settings.workspaces).filter((entry): entry is [ArchiveDomain, string] => Boolean(entry[1]));
}

export interface ArchiveSettingsRecord {
  settings: ArchiveSettings;
  revision: number;
  updatedBy: string | null;
  updatedAt: string;
}

export class ArchiveSettingsError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readArchiveSettings(db: PoolClient): Promise<ArchiveSettingsRecord> {
  const row = (
    await db.query<{ settings: unknown; revision: number; updated_by: string | null; updated_at: Date }>(
      'SELECT settings, revision, updated_by, updated_at FROM content_archive_settings WHERE id = 1',
    )
  ).rows[0];
  if (!row) throw new ArchiveSettingsError(500, '文档归档设置缺失（迁移 035 未执行）');
  return {
    settings: archiveSettingsSchema.parse(row.settings),
    revision: row.revision,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at.toISOString(),
  };
}

/** 乐观并发：revision 不是当前值就拒绝，免得两个人互相覆盖。由调用方开启事务。 */
export async function saveArchiveSettings(
  db: PoolClient,
  input: unknown,
  revision: number,
  actor: string,
): Promise<ArchiveSettingsRecord> {
  const settings = archiveSettingsSchema.parse(input);
  const targets = [...new Set(Object.values(settings.workspaces))];
  const found = (await db.query<{ slug: string }>('SELECT slug FROM workspaces WHERE slug = ANY($1)', [targets])).rows;
  const missing = targets.filter((s) => !found.some((r) => r.slug === s));
  if (missing.length) throw new ArchiveSettingsError(400, `工作区不存在：${missing.join('、')}`);
  const updated = await db.query<{ revision: number }>(
    `UPDATE content_archive_settings SET settings = $1, revision = revision + 1, updated_by = $2, updated_at = now()
     WHERE id = 1 AND revision = $3 RETURNING revision`,
    [JSON.stringify(settings), actor, revision],
  );
  if (!updated.rowCount) throw new ArchiveSettingsError(409, '设置已被别人改过，请刷新后再改');
  await db.query(
    `INSERT INTO content_archive_settings_history (revision, settings, updated_by, updated_at)
     SELECT revision, settings, updated_by, updated_at FROM content_archive_settings WHERE id = 1`,
  );
  return readArchiveSettings(db);
}

export async function listArchiveSettingsHistory(db: PoolClient, limit = 20) {
  return (
    await db.query<{ revision: number; updated_by: string | null; updated_at: Date }>(
      'SELECT revision, updated_by, updated_at FROM content_archive_settings_history ORDER BY revision DESC LIMIT $1',
      [limit],
    )
  ).rows.map((r) => ({ revision: r.revision, updatedBy: r.updated_by, updatedAt: r.updated_at.toISOString() }));
}

/**
 * 与目标工作区会议重复的本来源文件：正文去空白后前 300 字一致。
 * 默认参数保留 archive-import --capture-holds 的历史口径。
 */
export async function meetingDuplicateShas(db: PoolClient, domain?: ArchiveDomain, target = 'default'): Promise<Set<string>> {
  const ws = (await db.query<{ id: string }>('SELECT id FROM workspaces WHERE slug=$1', [target])).rows[0];
  if (!ws) return new Set();
  await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws.id]);
  const source = domain
    ? "(r.source_domain=$2 OR ($2='public-affairs' AND EXISTS (SELECT 1 FROM archive_raw_record_paths p WHERE p.raw_record_id=r.id AND p.source_domain=$2)))"
    : "r.source_domain IN ('98wiki','99wiki')";
  const rows = await db.query<{ sha256: string }>(
    `WITH meetings AS MATERIALIZED (
       SELECT DISTINCT left(regexp_replace(content,'[[:space:]]','','g'),300) AS prefix
       FROM assets WHERE workspace_id=$1 AND is_deleted IS NOT TRUE AND type IN ('meeting_minutes','meeting_note','transcript')
     ) SELECT DISTINCT r.sha256 FROM archive_raw_records r JOIN meetings m
       ON left(regexp_replace(r.extracted_text,'[[:space:]]','','g'),300)=m.prefix
     WHERE r.extraction_status='success' AND ${source} AND length(m.prefix)=300`,
    domain ? [ws.id, domain] : [ws.id],
  );
  return new Set(rows.rows.map((r) => r.sha256));
}

/** 暂缓集合：人工名单 + （开关打开时）与会议重复的文件 */
export async function heldShas(db: PoolClient, settings: ArchiveSettings, domain: ArchiveDomain = '98wiki') {
  const held = new Set(settings.holds.map((h) => h.sha256));
  const target = settings.workspaces[domain];
  if (settings.autoHoldMeetingFiles && target) {
    for (const s of await meetingDuplicateShas(db, domain, target)) held.add(s);
  }
  return held;
}
