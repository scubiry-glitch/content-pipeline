import { withWorkspaceTx } from '../../../../kernel/workspace/index.js';
import { recordRun } from '../../operations/runs.js';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { storeDocument } from '../../documents/store.js';
import { archiveDocument, archiveWorkspaces, type ArchiveDomain, type ArchiveRecord } from './document.js';

interface ImportOptions {
  domain: ArchiveDomain;
  /** 操作方已确认暂缓的文件 sha256，独立于会议资产后续的删除或编辑。 */
  held: ReadonlySet<string>;
  apply: boolean;
  pageSize?: number;
  /** 目的工作区 slug；不给时用 archiveWorkspaces 的默认映射。CLI 从文档归档设置（P6.2）读取 */
  workspaceSlug?: string;
  secretReasons?: readonly string[];
  /** P6.3 自动发布：低于这个信号层级的不导入（计入 belowTier），不给则全部导入 */
  minSignalTier?: 'low' | 'medium' | 'high';
  /** 预演时列出每份文件的去向，供人工确认 */
  listItems?: boolean;
}

const TIER_RANK = { low: 0, medium: 1, mid: 1, high: 2 } as const;
export interface ImportItem {
  rawId: string;
  title: string;
  path: string;
  tier: string;
  confidentiality?: string;
  action: 'new' | 'refresh' | 'duplicate' | 'held' | 'belowTier' | 'failed';
}

type Target = { id: string; file: string; text?: string };

async function loadTargets(db: PoolClient, workspaceId: string | null, hasLedger: boolean) {
  const files = new Map<string,string>();
  const texts = new Map<string,string>();
  if (workspaceId) {
    const existing = await db.query<Target>(
      'SELECT id,document_sha256 AS file FROM assets WHERE workspace_id=$1 AND document_sha256 IS NOT NULL AND is_deleted IS NOT TRUE', [workspaceId]);
    for (const row of existing.rows) files.set(row.file, row.id);
    if (hasLedger) {
      const aliases = await db.query<Target>(`SELECT a.id,i.file_sha256 AS file,i.text_sha256 AS text
        FROM content_archive_imports i JOIN assets a ON (a.workspace_id,a.id)=(i.workspace_id,i.asset_id)
        WHERE i.workspace_id=$1 AND a.is_deleted IS NOT TRUE AND a.document_sha256 IS NOT NULL`, [workspaceId]);
      for (const row of aliases.rows) {
        files.set(row.file, row.id);
        texts.set(row.text!, row.id);
      }
    }
  }
  return { files, texts };
}

async function recordImport(db: PoolClient, workspaceId: string, row: ArchiveRecord,
  doc: ReturnType<typeof archiveDocument>, targetId: string, isNew: boolean) {
  // 已录入的文档保留人工修改和更严格的密级。其他来源的元数据在各自的导入记录中保存。
  await db.query(`UPDATE assets SET confidentiality=CASE
      WHEN $3 OR $4='secret' THEN $4
      WHEN confidentiality='public' THEN $4 ELSE confidentiality END,
    signal_tier=CASE WHEN $3 OR metadata->'archive'->>'rawRecordId'=$5 THEN $7 ELSE signal_tier END,
    metadata=CASE WHEN $3 OR metadata->'archive'->>'rawRecordId'=$5
      THEN jsonb_set(coalesce(metadata,'{}'::jsonb),'{archive}',($6::jsonb->'archive') ||
        CASE WHEN metadata->'archive' ? 'category' THEN jsonb_build_object('category',metadata->'archive'->'category')
        ELSE '{}'::jsonb END) ELSE metadata END
    WHERE workspace_id=$1 AND id=$2`, [workspaceId,targetId,isNew,doc.confidentiality,row.id,JSON.stringify(doc.metadata),doc.signalTier]);
  await db.query(`INSERT INTO content_archive_imports(workspace_id,raw_id,file_sha256,text_sha256,source_updated_at,asset_id,metadata)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (workspace_id,raw_id) DO UPDATE SET file_sha256=EXCLUDED.file_sha256,text_sha256=EXCLUDED.text_sha256,
      source_updated_at=EXCLUDED.source_updated_at,asset_id=EXCLUDED.asset_id,metadata=EXCLUDED.metadata`,
    [workspaceId,row.id,row.sha256,row.text_sha256,row.updated_at,targetId,JSON.stringify(doc.metadata.archive)]);
}

/** 由调用方开启事务。预演允许目的工作区尚不存在，正式导入要求已建工作区和来源记录表。 */
export async function runArchiveImport(db: PoolClient, options: ImportOptions) {
  const { domain, held, apply, pageSize = 100 } = options;
  if (!Object.hasOwn(archiveWorkspaces, domain) || !Number.isInteger(pageSize) || pageSize <= 0) throw new Error('归档来源或批量大小无效');
  const slug = options.workspaceSlug ?? archiveWorkspaces[domain];
  const ws = await db.query('SELECT id FROM workspaces WHERE slug=$1',[slug]);
  const workspaceId: string | null = ws.rows[0]?.id ?? null;
  const hasLedger = (await db.query("SELECT to_regclass('content_archive_imports') IS NOT NULL AS present")).rows[0].present;
  if (apply && (!workspaceId || !hasLedger)) throw new Error('正式导入前须先建立目的工作区并执行 018-archive-imports.sql');
  if (workspaceId) await db.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
  if (apply) await db.query("SELECT pg_advisory_xact_lock(hashtext('archive-import:' || $1))", [workspaceId]);
  const { files, texts } = await loadTargets(db, workspaceId, hasLedger);

  const fingerprint = createHash('sha256');
  fingerprint.update(JSON.stringify([domain, workspaceId]));
  const stats = { domain, workspace: slug, workspaceExists: !!workspaceId, created: 0,
    duplicates: 0, refreshed: 0, held: 0, belowTier: 0, failed: 0, errors: [] as { id: string; reason: string }[] };
  const items: ImportItem[] = [];
  const note = (row: ArchiveRecord, action: ImportItem['action'], confidentiality?: string) => {
    if (options.listItems) items.push({ rawId: row.id, title: row.title, path: `${row.source_channel}/${row.source_path}`,
      tier: row.signal_tier, confidentiality, action });
  };
  const minRank = options.minSignalTier ? TIER_RANK[options.minSignalTier] : 0;
  const useLedger = hasLedger && !!workspaceId;
  const join = useLedger ? 'LEFT JOIN content_archive_imports i ON i.workspace_id=$5 AND i.raw_id=r.id' : '';
  // A globally deduplicated raw object can also arrive through this source's own path.
  const aliases = domain === 'public-affairs'
    ? 'LEFT JOIN LATERAL (SELECT source_path,source_channel FROM archive_raw_record_paths p WHERE p.raw_record_id=r.id AND p.source_domain=$1 ORDER BY source_path LIMIT 1) origin ON true' : '';
  const origin = domain === 'public-affairs' ? 'coalesce(origin.source_channel,r.source_channel) AS source_channel,coalesce(origin.source_path,r.source_path) AS source_path' : 'r.source_channel,r.source_path';
  const sourceFilter = domain === 'public-affairs' ? '(r.source_domain=$1 OR origin.source_path IS NOT NULL)' : 'r.source_domain=$1';
  const changed = useLedger ? 'AND (i.raw_id IS NULL OR i.source_updated_at < r.updated_at)' : '';
  let since: string | null = null;
  let afterId: string | null = null;
  for (;;) {
    const params: (string | number | null)[] = [domain,since,afterId,pageSize];
    if (useLedger) params.push(workspaceId);
    const batch = await db.query<ArchiveRecord & { previous: boolean }>(`
      SELECT r.id,r.sha256,r.text_sha256,r.title,r.original_filename,r.extracted_text,r.source_domain,
        ${origin},r.document_id,r.document_date::text,r.signal_score,r.signal_tier,
        r.confidential,r.confidentiality_reasons,r.document_enrichment,r.updated_at::text,
        ${useLedger ? '(i.raw_id IS NOT NULL)' : 'false'} AS previous
      FROM archive_raw_records r ${join} ${aliases}
      WHERE ${sourceFilter} AND r.extraction_status='success' ${changed}
        AND ($2::timestamptz IS NULL OR (r.updated_at,r.id)>($2::timestamptz,$3::uuid))
      ORDER BY r.updated_at,r.id LIMIT $4`, params);
    if (!batch.rows.length) break;
    for (const row of batch.rows) {
      fingerprint.update(JSON.stringify([row.id, row.updated_at, row.sha256, row.text_sha256]));
      if (held.has(row.sha256)) {
        fingerprint.update('held');
        stats.held++;
        note(row, 'held');
        continue;
      }
      if ((TIER_RANK[row.signal_tier] ?? 0) < minRank) {
        fingerprint.update('belowTier');
        stats.belowTier++;
        note(row, 'belowTier');
        continue;
      }
      let doc: ReturnType<typeof archiveDocument>;
      try {
        doc = archiveDocument({ ...row, source_domain: domain }, options.secretReasons);
      } catch (err) {
        fingerprint.update('failed');
        stats.failed++;
        stats.errors.push({ id: row.id, reason: (err as Error).message });
        note(row, 'failed');
        continue;
      }
      const existing = files.get(row.sha256) ?? texts.get(row.text_sha256);
      const id: string = existing ?? (apply && workspaceId ? (await storeDocument(db, workspaceId, doc)).id : doc.id);
      const created = id === doc.id;
      fingerprint.update(created ? 'new' : row.previous ? 'refresh' : 'duplicate');
      if (apply && workspaceId) await recordImport(db, workspaceId, row, doc, id, created);
      note(row, created ? 'new' : row.previous ? 'refresh' : 'duplicate', doc.confidentiality);
      if (created) stats.created++;
      else if (row.previous) stats.refreshed++;
      else stats.duplicates++;
      files.set(row.sha256, id);
      texts.set(row.text_sha256, id);
    }
    const last = batch.rows[batch.rows.length-1];
    since = last.updated_at;
    afterId = last.id;
  }
  return { ...stats, fingerprint: fingerprint.digest('hex'), ...(options.listItems ? { items } : {}) };
}

/** Operational apply owns the commit boundary, including the operator's preview fingerprint check. */
/** allowFailed：自动发布（P6.3）时个别文件校验失败只记数，不让整批卡住；人工导入保持整批回滚。 */
export async function applyArchiveImport(ws: string, options: Omit<ImportOptions, 'apply'>, expected?: string, allowFailed = false) {
  return recordRun(
    ws,
    'archive_import',
    () =>
      withWorkspaceTx(ws, async (db) => {
        const target = await db.query('SELECT id FROM workspaces WHERE id=$1 AND slug=$2 FOR SHARE', [
          ws,
          options.workspaceSlug ?? archiveWorkspaces[options.domain],
        ]);
        if (!target.rowCount) throw Error('归档目标工作区已变更');
        const stats = await runArchiveImport(db, { ...options, apply: true });
        if (expected && stats.fingerprint !== expected) throw Error('当前批次与已确认的预演不同，整批回滚');
        if (stats.failed && !allowFailed) throw Error('归档校验失败，整批回滚: ' + JSON.stringify(stats.errors));
        return stats;
      }),
    ({ created, duplicates, refreshed, held, belowTier, failed }) => ({ created, duplicates, refreshed, held, belowTier, failed }),
  );
}
