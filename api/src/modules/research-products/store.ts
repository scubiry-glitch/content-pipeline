import { freshnessGap } from './publicSearch.js';
import { studyInput } from './dualTrack.js';
import { evaluateEgressGate } from '../../kernel/egress/gate.js';
import { eligibleFeed, feedChannels, financeChannels } from './financeFeeds.js';
import { nonNews } from './newsIntake.js';
import type { Concern } from './concerns.js';
import { scheduleStatus } from './schedule.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  configSchema,
  date,
  evidenceEntry,
  fail,
  hash,
  cutoffInstant,
  publication,
  thesisSchema,
  topicsSchema,
  type Config,
  type Evidence,
  type Product,
  type Topic,
} from './contracts.js';
import { buildInternalIndex, type IndexTerm } from './internalIndex.js';

export type Tx = <T>(workspace: string, fn: (client: PoolClient) => Promise<T>) => Promise<T>;
export type DB = Pick<PoolClient, 'query'>;
type Actor = { id: string; role: string };
export interface Input {
  trigger?: 'scheduled' | 'manual' | 'reevaluation';
  config: Config;
  configRevision: number;
  cutoff: string;
  evidence?: Evidence[];
  gaps?: string[];
  history?: { key: string; title: string; mechanism: string; date: string }[];
  dismissedTopics?: { title: string; reason: string; date: string; mechanism?: string }[];
  parent?: string;
  topic?: Topic;
  cardVersion?: number;
  localEvidenceIds?: string[];
  concerns?: Concern[];
  priorConcernIds?: string[];
  concernActions?: Record<string,{action:'watch'|'study'|'dismiss'; at:string}>;
  publicBenchmark?: boolean;
  previousDailyFacts?: string[];
  priorFacts?: string[];
  internalIndex?: IndexTerm[];
}
export interface Run {
  id: string;
  workspace_id: string;
  product: Product;
  kind: 'daily' | 'topics' | 'study';
  business_key: string;
  version: number;
  issue_date: string;
  state: string;
  step: string;
  input: Input;
  result: Record<string, any>;
  decisions: any[];
  claim: string | null;
  attempts: number;
  error: string | null;
}
export type Artifact = { name: string; mime: string; data: Buffer };
const columns = "*, to_char(issue_date,'YYYY-MM-DD') AS issue_date";
export async function getRun(db: DB, ws: string, id: string, lock = false): Promise<Run> {
  const r = await db.query(
    'SELECT ' + columns + ' FROM research_runs WHERE workspace_id=$1 AND id=$2' + (lock ? ' FOR UPDATE' : ''),
    [ws, id],
  );
  return r.rows[0] ?? fail(404, '研究任务不存在');
}
export async function getProduct(
  db: DB,
  ws: string,
  key: Product,
  lock = false,
): Promise<{ config: Config; revision: number }> {
  const r = await db.query(
    'SELECT config,revision FROM research_products WHERE workspace_id=$1 AND product=$2' +
      (lock ? ' FOR UPDATE' : ''),
    [ws, key],
  );
  return r.rows[0] ?? fail(404, '本工作区未配置此产品');
}
export async function requireIsolatedDeliveryRole(db: DB) {
  const result = await db.query(
    "SELECT current_setting('row_security')='on' AND row_security_active('research_deliveries'::regclass) AS isolated",
  );
  if (!result.rows[0]?.isolated) fail(409, '正式投递需要启用行级隔离的应用角色');
}
export async function putProduct(db: DB, ws: string, key: Product, input: Config, previous: number) {
  const config = configSchema.parse(input);
  if (config.enabled && config.delivery.mode === 'live') await requireIsolatedDeliveryRole(db);
  const r =
    previous === 0
      ? await db.query(
          'INSERT INTO research_products(workspace_id,product,config) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING revision',
          [ws, key, config],
        )
      : await db.query(
          'UPDATE research_products SET config=$3,revision=revision+1 WHERE workspace_id=$1 AND product=$2 AND revision=$4 RETURNING revision',
          [ws, key, config, previous],
        );
  return r.rows[0] ?? fail(409, '产品配置已有新版本，请重新载入');
}
export const intake = z.object({ entry: evidenceEntry, publication: publication.optional() }).strict();
export async function saveEvidence(db: DB, ws: string, body: z.infer<typeof intake>) {
  const { entry, publication: pub } = intake.parse(body);
  let sourceId: string | null = null;
  let ref = entry.origin.trim();
  let sourceDigest = '';
  if (pub) {
    if (!pub.content.includes(entry.quote)) fail(422, '证据摘录须能定位到所附公开原文');
    const url = new URL(pub.url);
    if (url.username || url.password) fail(422, '公开原文地址不能携带凭证');
    url.hash = '';
    sourceDigest = hash(JSON.stringify([pub.publisher, pub.publishedAt, pub.content]));
    // Only the explicitly public original enters this store. Notes and queries are stored per workspace.
    await db.query(
      'INSERT INTO research_source_versions(url,publisher,published_at,content,digest) VALUES($1,$2,$3,$4,$5) ON CONFLICT(url,digest) DO NOTHING',
      [url.href, pub.publisher, pub.publishedAt, pub.content, sourceDigest],
    );
    sourceId = (
      await db.query('SELECT id FROM research_source_versions WHERE url=$1 AND digest=$2', [
        url.href,
        sourceDigest,
      ])
    ).rows[0].id;
  }
  const digest = hash(JSON.stringify([sourceDigest, entry]));
  await db.query(
    'INSERT INTO research_evidence(workspace_id,source_id,source_ref,source_date,digest,entry) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,digest) DO NOTHING',
    [ws, sourceId, ref, entry.observedAt, digest, entry],
  );
  const r = await db.query('SELECT id FROM research_evidence WHERE workspace_id=$1 AND digest=$2', [
    ws,
    digest,
  ]);
  return r.rows[0].id as string;
}
export async function createIssue(
  db: DB,
  ws: string,
  key: Product,
  day: string,
  previousVersion?: number,
  source: 'scheduled' | 'manual' = 'manual',
): Promise<Run> {
  date.parse(day);
  const p = await getProduct(db, ws, key, true);
  if (!p.config.enabled) fail(409, '本工作区产品已停用');
  const k = key === 'learning' ? 'topics' : 'daily';
  const r = await db.query(
    'SELECT ' +
      columns +
      ' FROM research_runs WHERE workspace_id=$1 AND product=$2 AND kind=$3 AND business_key=$4 ORDER BY version DESC LIMIT 1',
    [ws, key, k, day],
  );
  const last: Run | undefined = r.rows[0];
  if (last && previousVersion === undefined) return last;
  if (
    previousVersion !== undefined &&
    (!last || last.version !== previousVersion || !['ready', 'failed'].includes(last.state))
  )
    fail(409, '重评需要当前已结束版本');
  const c = await db.query('SELECT ($1::date + $2::time) AT TIME ZONE $3 AS cutoff', [
    day,
    p.config.cutoff,
    p.config.timezone,
  ]);
  const cutoff: Date = c.rows[0].cutoff;
  if (cutoff.getTime() > Date.now()) fail(409, '本期尚未到截稿时间');
  const input: Input = {
    config: p.config,
    configRevision: p.revision,
    cutoff: cutoff.toISOString(),
    trigger: previousVersion === undefined ? source : 'reevaluation',
  };
  return (
    await db.query(
      "INSERT INTO research_runs(workspace_id,product,kind,business_key,issue_date,version,state,step,input) VALUES($1,$2,$3,$4,$4::text::date,$5,'queued','compose',$6) RETURNING " +
        columns,
      [ws, key, k, day, (last?.version ?? 0) + 1, input],
    )
  ).rows[0];
}
export async function claimRun(db: DB, ws: string, kind?: Run['kind']): Promise<Run | undefined> {
  const r = await db.query(
    `WITH candidate AS (
    SELECT r.id FROM research_runs r JOIN research_products p USING(workspace_id,product)
    WHERE r.workspace_id=$1 AND ($3::text IS NULL OR r.kind=$3) AND (p.config->>'enabled')::boolean
      AND (r.state='queued' OR (r.state='running' AND r.lease_until<now()))
    ORDER BY r.created_at FOR UPDATE OF r SKIP LOCKED LIMIT 1)
    UPDATE research_runs r SET state='running',claim=$2,lease_until=now()+interval '5 minutes',attempts=attempts+1,error=NULL,updated_at=now()
    FROM candidate c WHERE r.workspace_id=$1 AND r.id=c.id RETURNING r.*,to_char(r.issue_date,'YYYY-MM-DD') AS issue_date`,
    [ws, randomUUID(), kind ?? null],
  );
  const job = r.rows[0];
  if (job) {
    await db.query(
      "UPDATE research_attempts SET state='expired',finished_at=now() WHERE workspace_id=$1 AND run_id=$2 AND state='running'",
      [ws, job.id],
    );
    await db.query(
      "INSERT INTO research_attempts(workspace_id,run_id,claim,step,state) VALUES($1,$2,$3,$4,'running')",
      [ws, job.id, job.claim, job.step],
    );
  }
  return r.rows[0];
}
export async function owned(db: DB, run: Run) {
  const current = await getRun(db, run.workspace_id, run.id, true);
  if (!run.claim || current.claim !== run.claim || current.state !== 'running')
    fail(409, '本次执行租约已结束');
  return current;
}
export function collectDismissedTopics(
  rows: { day: string; archive?: { rejected?: any[] }; result?: { rejected?: any[] } }[],
  dismissed: Map<string, { title: string; reason: string; date: string; mechanism?: string }> = new Map(),
) {
  for (const row of rows) {
    for (const item of row.archive?.rejected ?? row.result?.rejected ?? []) {
      if (item?.internal) continue;
      const rawReason = typeof item?.reason === 'string' ? item.reason.trim() : '';
      if (rawReason.startsWith('本期该层级名额已满') || rawReason === '本期该机制或层级已入选') continue;
      const title = item?.title ?? item?.signal;
      if (typeof title !== 'string' || !title.trim()) continue;
      const reason = [item.reason, item.action, item.ledger]
        .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
        .join(' · ');
      const mechanism =
        typeof item?.mechanism === 'string' && item.mechanism.trim() ? item.mechanism.trim() : undefined;
      dismissed.set(JSON.stringify([row.day, title]), { title, reason, date: row.day, mechanism });
    }
  }
  return [...dismissed.values()];
}
export async function freeze(db: DB, run: Run, gaps: string[], concerns?: Concern[]) {
  const ws = run.workspace_id;
  const r = await owned(db, run);
  if (r.input.evidence && (r.kind !== 'study' || r.step !== 'draft' || r.result.studyEvidenceFrozen))
    return r;
  const ev = await db.query(
    `SELECT e.id,e.digest,e.entry,e.source_id AS "sourceId",s.url,s.publisher FROM research_evidence e
    LEFT JOIN research_source_versions s ON s.id=e.source_id
    WHERE workspace_id=$1 AND source_date<=$2::timestamptz
    AND (source_date>=$2::timestamptz-($3::int*interval '1 day') OR (source_ref LIKE 'asset:%' AND $5='learning')
      OR ($7::boolean AND source_id IS NOT NULL AND entry->>'confidentiality'='public'
          AND source_date >= $2::timestamptz - interval '30 days'))
    AND (source_ref NOT LIKE 'asset:%' OR e.id=ANY($6::uuid[]))
    AND (entry->>'channel'='' OR entry->>'channel'=ANY($4::text[])) ORDER BY source_date DESC,e.id LIMIT 250`,
    [
      ws,
      r.input.cutoff,
      r.input.config.lookbackDays,
      [...r.input.config.channels, ...financeChannels(r.kind, r.input.config.financeFeeds),
        ...feedChannels(r.kind, r.input.config.financeFeeds)],
      r.product,
      r.input.localEvidenceIds ?? [],
      r.kind === 'topics', // 公开趋势基线可回看 30 天，不扩大内部材料或日报的时间窗。
    ],
  );
  const entries = new Map((r.input.evidence ?? []).map((e) => [e.id, e]));
  const feedVersions = new Set<string>();
  for (const row of ev.rows) {
    if (!eligibleFeed(r.kind, row.entry)) continue;
    if (row.sourceId && feedChannels('topics', true).includes(row.entry.channel)) {
      if (feedVersions.has(row.sourceId)) continue;
      feedVersions.add(row.sourceId);
    }
    if (r.kind !== 'study' && row.sourceId && (row.entry.channel === '当日农历 节日' || nonNews(row.entry.title))) continue;
    entries.set(row.id, {
      ...row.entry,
      id: row.id,
      sourceId: row.sourceId,
      digest: row.digest,
      sourceUrl: row.url,
      publisher: row.publisher,
    });
  }
  const stale = freshnessGap([...entries.values()],r.input.cutoff);
  if (stale && r.kind!=='study') gaps.push(stale);
  const h = await db.query(
    `SELECT DISTINCT ON(business_key) result,decisions,issue_date::text AS day FROM research_runs
    WHERE workspace_id=$1 AND product=$2 AND kind='topics' AND state='ready'
    AND (issue_date<$3 OR (issue_date=$3 AND updated_at<=$4)) AND issue_date>=$3::date-30
    ORDER BY business_key,version DESC`,
    [ws, r.product, r.issue_date, r.input.cutoff],
  );
  const archives = await db.query(
    `SELECT DISTINCT ON(issue_date) archive,issue_date::text AS day FROM research_topic_archives
    WHERE workspace_id=$1 AND (issue_date<$2 OR (issue_date=$2 AND imported_at<=$3))
    AND issue_date>=$2::date-30 ORDER BY issue_date,imported_at DESC,digest DESC`,
    [ws, r.issue_date, r.input.cutoff],
  );
  const currentDays = new Set(h.rows.map((row) => row.day));
  const history = h.rows.filter((row) => row.day !== r.issue_date).flatMap((row) =>
    (row.result.topics ?? []).map((t: Topic) => ({
      key: t.key,
      title: t.title,
      mechanism: t.mechanism,
      date: row.day,
    })),
  );
  const priorConcernIds = new Set<string>();
  for (const row of h.rows) {
    if (row.day === r.issue_date) continue;
    for (const t of row.result.topics ?? []) {
      if (!t.concern) continue;
      for (const id of t.concern.evidenceIds ?? []) priorConcernIds.add(id);
      if (t.concern.resonance) history.push({key:t.concern.key, title:'内部议题',mechanism:'内部议题',date:row.day});
      else {
        const entry = history.find(item=>item.key===t.key && item.date===row.day);
        if (entry) Object.assign(entry,{title:'内部议题',mechanism:'内部议题'});
      }
    }
  }
  for (const row of archives.rows) {
    if (row.day === r.issue_date || currentDays.has(row.day)) continue;
    for (const t of row.archive.selected)
      history.push({ key: t.title, title: t.title, mechanism: t.gates.T6 ?? t.title, date: row.day });
  }
  // The original 98wiki ledger uses title/reason. 99wiki uses signal/action/ledger.
  const dismissed = new Map<
    string,
    { title: string; reason: string; date: string; mechanism?: string }
  >();
  const concernActions: NonNullable<Input['concernActions']> = {};
  if (r.kind === 'topics') {
    for (const row of h.rows) {
      for (const t of row.result.topics ?? []) {
        const d = (row.decisions ?? []).filter((v:any) => v.stage==='topic' && v.key===t.key && v.at<=r.input.cutoff).at(-1);
        if (!d) continue;
        const k = t.concern?.key;
        if (k && (!concernActions[k] || concernActions[k].at < d.at))
          concernActions[k] = {action:d.action,at:d.at};
        if (t.key.startsWith('internal-')) continue;
        const reason = d.action==='dismiss' ? '暂不关注' : d.action==='study' ? '已立项' : '持续观察';
        dismissed.set(JSON.stringify([row.day,t.key]),{title:t.title,mechanism:t.mechanism,reason,date:row.day});
      }
    }
    collectDismissedTopics([...archives.rows, ...h.rows], dismissed);
  }
  const previousDailyFacts = r.kind === 'daily' ? (await db.query(
    `WITH previous AS (
       SELECT DISTINCT ON (issue_date) result FROM research_runs
       WHERE workspace_id=$1 AND product=$2 AND kind='daily' AND state='ready'
       AND issue_date BETWEEN $3::date-7 AND $3::date-1 AND updated_at <= $4::timestamptz
       ORDER BY issue_date DESC, version DESC
     )
     SELECT item->>'fact' fact FROM previous
     CROSS JOIN LATERAL jsonb_array_elements(result->'sections') s
     CROSS JOIN LATERAL jsonb_array_elements(s->'items') item
     WHERE jsonb_typeof(item->'fact')='string'`,
    [ws,r.product,r.issue_date,r.input.cutoff],
  )).rows.map(row=>row.fact) : undefined;
  const priorFacts =
    r.kind === 'study'
      ? (
          await db.query(
            `SELECT fact->>'fact' AS text FROM research_runs previous
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(previous.result->'draft'->'newFacts','[]'::jsonb)) fact
    WHERE previous.workspace_id=$1 AND previous.kind='study' AND previous.state='ready' AND previous.id<>$2
    ORDER BY previous.updated_at DESC LIMIT 300`,
            [ws, r.id],
          )
        ).rows.map((row) => row.text)
      : [];
  let internalIndex: IndexTerm[] | undefined;
  if (r.kind === 'topics') {
    // config.cutoff 是 HH:MM（input.cutoff 在 claim 阶段已是绝对 ISO，不能再进 cutoffInstant）。
    const cutoffAt = cutoffInstant(r.issue_date, r.input.config.cutoff, r.input.config.timezone);
    internalIndex = await buildInternalIndex(
      db,
      ws,
      [
        r.input.config.scope,
        ...r.input.config.channels,
        ...history.map((h) => h.key + ' ' + h.mechanism),
        ...(r.input.evidence ?? []).slice(0, 40).map((e) => e.title),
      ].filter((s): s is string => typeof s === 'string' && s.trim() !== ''),
      cutoffAt,
    );
  }
  r.input = {
    ...r.input,
    evidence: [...entries.values()].filter(e=>!r.input.publicBenchmark ||
      (e.sourceId && e.confidentiality==='public' && r.input.config.channels.includes(e.channel))),
    ...(concerns ? { concerns, concernActions, priorConcernIds:[...priorConcernIds] } : {}),
    // gaps 只反映本次采集周期：旧失败文本不保留（否则重试成功后仍会误导合成）。
    gaps: [...new Set(gaps)],
    history: r.input.publicBenchmark ? [] : history,
    ...(r.kind === 'topics' ? { dismissedTopics: [...dismissed.values()] } : {}),
    ...(previousDailyFacts ? {previousDailyFacts} : {}),
    priorFacts: r.input.publicBenchmark ? [] : priorFacts,
    internalIndex,
  };
  if (r.kind === 'study' && r.step === 'draft') r.result.studyEvidenceFrozen = true;
  await db.query('UPDATE research_runs SET input=$3,result=$4 WHERE workspace_id=$1 AND id=$2', [
    ws,
    r.id,
    r.input,
    r.result,
  ]);
  return r;
}
export async function finish(
  db: DB,
  run: Run,
  state: string,
  result: Run['result'],
  artifacts: Artifact[] = [],
  step = run.step,
) {
  await owned(db, run);
  if (run.kind === 'topics') {
    // Include supplementary search and internal citations in the same transaction as the result.
    await db.query('UPDATE research_runs SET input=$3 WHERE workspace_id=$1 AND id=$2', [run.workspace_id,run.id,run.input]);
  }
  if (artifacts.length) {
    const prefix = run.step === 'annex' ? 'annex-page-%' : 'report-page-%';
    await db.query(
      'DELETE FROM research_artifacts WHERE workspace_id=$1 AND run_id=$2 AND name LIKE $3 AND NOT(name=ANY($4::text[]))',
      [run.workspace_id, run.id, prefix, artifacts.map((a) => a.name)],
    );
  }
  for (const a of artifacts) {
    await db.query(
      'INSERT INTO research_artifacts(workspace_id,run_id,name,mime,digest,content) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,run_id,name) DO UPDATE SET digest=excluded.digest,content=excluded.content,mime=excluded.mime',
      [run.workspace_id, run.id, a.name, a.mime, hash(a.data), a.data],
    );
  }
  await db.query(
    'UPDATE research_runs SET state=$3,result=$4,step=$5,claim=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND id=$2',
    [run.workspace_id, run.id, state, result, step],
  );
  await db.query(
    "UPDATE research_attempts SET state='completed',finished_at=now() WHERE workspace_id=$1 AND run_id=$2 AND claim=$3",
    [run.workspace_id, run.id, run.claim],
  );
}
export async function selectTopic(db: DB, ws: string, id: string, key: string, actor?: Actor & { confirmed: boolean }): Promise<Run> {
  const parent = await getRun(db, ws, id, true);
  if (parent.kind !== 'topics' || parent.state !== 'ready') fail(409, '请从已验收的选题单中选题');
  const p = await getProduct(db, ws, 'learning');
  if (!p.config.enabled) fail(409, '产品已停用');
  const topic =
    topicsSchema.parse(parent.result).topics.find((t) => t.key === key) ?? fail(404, '选题不存在');
  const business = parent.id + '/' + topic.key;
  if (topic.concern) {
    if (!actor?.confirmed || !actor.id.trim()) fail(409, '需确认只检索公开对标问题');
    if (!p.config.approverRoles.includes(actor.role as 'owner')) fail(403,'本工作区角色无外部对标检索权限');
    const gate = await evaluateEgressGate(db, {
      workspaceId:ws, channel:'webhook',destination:'research-public-benchmark',
      items:[{id:topic.concern.key,confidentiality:'internal'}],
      payloadSummary:topic.concern.reference,actorId:actor.id,humanConfirmed:true,confirmedBy:actor.id,
    });
    if (!gate.allowed) fail(403,'外发门禁未通过');
  }
  const input: Input = { ...studyInput(parent.input,topic), parent:id, cardVersion:1 };
  await db.query(
    `INSERT INTO research_runs(workspace_id,product,kind,business_key,issue_date,version,state,step,input)
    VALUES($1,'learning','study',$2,$3,1,'queued','card',$4) ON CONFLICT DO NOTHING`,
    [ws, business, parent.issue_date, input],
  );
  return (
    await db.query(
      'SELECT ' +
        columns +
        " FROM research_runs WHERE workspace_id=$1 AND business_key=$2 AND kind='study' AND version=1",
      [ws, business],
    )
  ).rows[0];
}
export async function decide(
  db: DB,
  ws: string,
  id: string,
  actor: Actor,
  stage: 'card' | 'final',
  expected: string,
  accept: boolean,
  note: string,
) {
  const r = await getRun(db, ws, id, true);
  const p = await getProduct(db, ws, r.product);
  if (!p.config.enabled) fail(409, '产品已停用');
  if (!p.config.approverRoles.includes(actor.role as Config['approverRoles'][number]))
    fail(403, '本工作区角色无确认权限');
  const prev = r.decisions.find((d) => d.stage === stage && d.digest === expected);
  if (prev) {
    if (prev.accept === accept && prev.actor === actor.id) return r;
    fail(409, '版本已有决定');
  }
  if (
    r.kind !== 'study' ||
    r.state !== (stage === 'card' ? 'awaiting_card' : 'awaiting_final') ||
    r.result.approvalDigest !== expected
  )
    fail(409, '请重新读取待确认版本');
  if (stage === 'card' && accept && thesisSchema.parse(r.result.card).decision === 'NO-GO')
    fail(409, '证据不足，请先补证并修订论点卡');
  const decisions = [
    ...r.decisions,
    {
      stage,
      digest: expected,
      actor: actor.id,
      at: new Date().toISOString(),
      accept,
      note,
      document:
        stage === 'card'
          ? r.result.card
          : { draft: r.result.draft, main: r.result.main, annex: r.result.annex, reviews: r.result.reviews },
    },
  ];
  const step = stage === 'card' ? (accept ? 'draft' : 'card') : 'draft';
  const state = stage === 'final' && accept ? 'ready' : 'queued';
  if (!accept) {
    r.result.revisionRequest = note;
    delete r.result.studyEvidenceFrozen;
    if (stage === 'card') delete r.input.evidence;
    if (stage === 'final')
      await db.query(
        `INSERT INTO research_artifacts(workspace_id,run_id,name,mime,digest,content)
      SELECT workspace_id,run_id,$3||name,mime,digest,content FROM research_artifacts
      WHERE workspace_id=$1 AND run_id=$2 AND name NOT LIKE 'revision-%' ON CONFLICT DO NOTHING`,
        [ws, id, 'revision-' + decisions.length + '-'],
      );
  }
  if (stage === 'card' && !accept) r.input.cardVersion = (r.input.cardVersion ?? 1) + 1;
  if (state === 'queued' && (step === 'draft' || !accept)) r.input.cutoff = new Date().toISOString();
  return (
    await db.query(
      'UPDATE research_runs SET input=$3,result=$4,decisions=$5,state=$6,step=$7,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING ' +
        columns,
      [ws, id, r.input, r.result, JSON.stringify(decisions), state, step],
    )
  ).rows[0];
}
export async function dueIssues(db: DB, ws: string, now: Date) {
  const rows = (await db.query('SELECT product,config FROM research_products WHERE workspace_id=$1', [ws]))
    .rows;
  for (const { product, config } of rows) {
    const status = scheduleStatus(config, now);
    if (status.mode === 'due') await createIssue(db, ws, product, status.day, undefined, 'scheduled');
  }
}
