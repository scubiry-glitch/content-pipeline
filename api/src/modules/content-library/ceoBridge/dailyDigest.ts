// api/src/modules/content-library/ceoBridge/dailyDigest.ts
// 知识看板每日速览（App 2 → 飞书）：昨日信号三分类 —— 高热 / 遗忘事项 / 内在矛盾
// 零 LLM：全部为确定性聚合 + SQL；经 kernel/egress 门禁外发（与 CEO 每日焦点同一管线，ADR-006 P3.3）
//
//   高热     —— 最近 48h 有新证据的故事线，按 signal.score5 降序（storylines 诊断信号）
//   遗忘事项 —— ≥14 天无新证据的高/中档故事线，最久未动优先（防"曾经重要、悄悄烂尾"）
//   内在矛盾 —— content_facts 同 subject+predicate 不同 object 的口径冲突（Layer 4 矛盾检测的核心 SQL，
//               这里做确定性重查，不调用 ContradictionDetector 的 LLM 分支）
//
// 注意：显式按 workspace_id 过滤（规则 9）；条目保密级别继承成员证据/资产的最高级别。

import type { DatabaseAdapter } from '../../ceo/types.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { createHash } from 'node:crypto';
import { sourceKey } from '../storylines/aggregation.js';
import { loadKnowledgeProjection, type KnowledgeProjection } from '../views/projection.js';
import {
  enforceEgressGate,
  publish as publishOutboxEvent,
  type EgressCheckResult,
  type EgressItem,
} from '../../../kernel/index.js';
import { resolveWorkspaceName, sendViaLarkCli } from '../../ceo/planning/feishuPush.js';
import {
  boundDestinations,
  readPushRefs,
  resolveDailyDestination,
} from '../../ceo/planning/dailyPushSettings.js';

export const KB_DAILY_DIGEST_PUSHED_EVENT = 'kb.daily_digest_pushed';

const DAY_MS = 86_400_000;
const HOT_WINDOW_H = 48; // 高热窗口：最近 48h 有新证据
const FORGOTTEN_DAYS = 14; // 遗忘阈值：≥14 天无新证据
const TOP_N = 3; // 每类最多展示条数
const FACT_SCAN_LIMIT = 800; // 矛盾扫描只看最近 800 条 current 事实

type Confidentiality = 'public' | 'internal' | 'secret';
const CONF_RANK: Record<string, number> = { public: 0, internal: 1, secret: 2 };
const rankOf = (c: string | null | undefined): number => CONF_RANK[c ?? 'internal'] ?? 1;
const highest = (list: Array<string | null | undefined>): Confidentiality =>
  list.reduce<string>((acc, c) => (rankOf(c) > rankOf(acc) ? String(c) : acc), 'internal') as Confidentiality;

export interface DigestSignalLine {
  key: string;
  label: string;
  score5: number;
  tier: 'high' | 'mid' | 'low';
  memberCount: number;
  lastEvidenceAt: string | null;
  ageHours: number | null;
  confidentiality: Confidentiality;
}

export interface DigestContradiction {
  key: string;
  subject: string;
  predicate: string;
  objectA: string;
  objectB: string;
  objectCount: number;
  latestAt: string;
  confidentiality: Confidentiality;
}

export interface KnowledgeDailyDigest {
  workspaceId: string;
  generatedAt: string;
  lineCount: number;
  headline: string | null;
  attention: { anchor: number; okr: number; dirty: number; split: number };
  hot: DigestSignalLine[];
  forgotten: DigestSignalLine[];
  contradictions: DigestContradiction[];
  highestConfidentiality: Confidentiality;
}

const ATTENTION_LABELS: Record<string, string> = {
  anchor_candidate: '强候选',
  okr_candidate: '可升级 OKR',
  dirty: '脏归属',
  split_review: '疑似分裂',
};

/** 与 webapp overviewModel.overviewHeadline 同口径的一句话结论 */
export function digestHeadline(lineCount: number, counts: Record<string, number>): string {
  const anchors = counts.anchor_candidate ?? 0;
  const okr = counts.okr_candidate ?? 0;
  const cleanup = (counts.dirty ?? 0) + (counts.split_review ?? 0);
  if (anchors + okr + cleanup === 0) return `${lineCount} 条故事线，目前没有待你处理的归属问题`;
  const parts: string[] = [];
  if (anchors > 0) parts.push(`${anchors} 条强候选等你确认`);
  if (okr > 0) parts.push(`${okr} 条可升级 OKR`);
  if (cleanup > 0) parts.push(`${cleanup} 条需要清理`);
  return `${lineCount} 条故事线里，${parts.join('，')}`;
}

const clip = (s: string, n: number) => {
  const t = (s ?? '').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** 每条故事线的最近证据时间（成员节点 at 的最大值）+ 继承保密级别 */
function lineMeta(
  p: KnowledgeProjection,
  l: KnowledgeProjection['lines'][number],
  now: Date,
): { lastEvidenceAt: string | null; ageHours: number | null; confidentiality: Confidentiality } {
  let last: Date | null = null;
  const confList: Array<string | null | undefined> = [];
  for (const m of l.members as Array<{ kind: string; id: string }>) {
    const node = p.nodeByKey.get(sourceKey(m));
    if (!node) continue;
    confList.push(node.confidentiality);
    if (node.at) {
      const t = new Date(node.at);
      if (!Number.isNaN(t.getTime()) && (last === null || t > last)) last = t;
    }
  }
  const ageHours = last ? Math.max(0, (now.getTime() - last.getTime()) / 3_600_000) : null;
  return {
    lastEvidenceAt: last ? last.toISOString() : null,
    ageHours,
    confidentiality: highest(confList),
  };
}

function toSignalLine(
  p: KnowledgeProjection,
  l: KnowledgeProjection['lines'][number],
  now: Date,
): DigestSignalLine {
  const meta = lineMeta(p, l, now);
  return {
    key: l.key,
    label: l.label,
    score5: l.signal.score5,
    tier: l.signal.tier,
    memberCount: l.memberCount,
    lastEvidenceAt: meta.lastEvidenceAt,
    ageHours: meta.ageHours,
    confidentiality: meta.confidentiality,
  };
}

const isArchived = (l: KnowledgeProjection['lines'][number]) =>
  l.status === 'archived' || l.flags.includes('archived');

/** 内在矛盾：同 subject+predicate、object 不同的 current 事实对（零 LLM，确定性 SQL + 聚合） */
async function scanContradictions(
  db: StorylineQueryClient,
  workspaceId: string,
): Promise<DigestContradiction[]> {
  const res = await db.query(
    `SELECT cf.subject, cf.predicate, cf.object, cf.confidence::float8 AS confidence, cf.created_at, a.confidentiality
       FROM content_facts cf
       JOIN assets a ON a.id = cf.asset_id
      WHERE a.workspace_id = $1 AND cf.is_current = true
      ORDER BY cf.created_at DESC
      LIMIT $2`,
    [workspaceId, FACT_SCAN_LIMIT],
  );
  interface FactRow { subject: string; predicate: string; object: string; confidence: number; created_at: Date | string; confidentiality: string | null }
  const groups = new Map<string, FactRow[]>();
  for (const row of res.rows as FactRow[]) {
    const key = `${row.subject}\u0000${row.predicate}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const out: DigestContradiction[] = [];
  for (const [key, rows] of groups) {
    const objects = [...new Set(rows.map((r) => r.object))]; // rows 已按 created_at DESC
    if (objects.length < 2) continue;
    const [subject, predicate] = key.split('\u0000');
    const sorted = [...rows].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
    out.push({
      key: `contradiction:${subject}/${predicate}`,
      subject,
      predicate,
      objectA: objects[0],
      objectB: objects[1],
      objectCount: objects.length,
      latestAt: sorted[0].created_at instanceof Date ? sorted[0].created_at.toISOString() : String(sorted[0].created_at),
      confidentiality: highest(rows.map((r) => r.confidentiality)),
    });
  }
  return out.sort((a, b) => new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime()).slice(0, TOP_N);
}

export async function getKnowledgeDailyDigest(
  db: StorylineQueryClient,
  workspaceId: string,
  opts: { now?: Date } = {},
): Promise<KnowledgeDailyDigest> {
  const now = opts.now ?? new Date();
  const p = await loadKnowledgeProjection(db, workspaceId, null, undefined);

  const live = p.lines.filter((l) => !isArchived(l));
  const withMeta = live.map((l) => ({ line: l, sig: toSignalLine(p, l, now) }));

  // 高热：最近 48h 有新证据，按 score5 降序
  const hot = withMeta
    .filter((x) => x.sig.ageHours != null && x.sig.ageHours <= HOT_WINDOW_H)
    .sort((a, b) => b.sig.score5 - a.sig.score5 || b.sig.memberCount - a.sig.memberCount)
    .slice(0, TOP_N)
    .map((x) => x.sig);

  // 遗忘事项：≥14 天无新证据的高/中档线，最久未动优先
  const forgotten = withMeta
    .filter(
      (x) =>
        x.sig.ageHours != null &&
        x.sig.ageHours >= FORGOTTEN_DAYS * 24 &&
        x.sig.tier !== 'low',
    )
    .sort((a, b) => (b.sig.ageHours ?? 0) - (a.sig.ageHours ?? 0))
    .slice(0, TOP_N)
    .map((x) => x.sig);

  const contradictions = await scanContradictions(db, workspaceId);

  const counts = (p.counts ?? {}) as Record<string, number>;
  const digest: KnowledgeDailyDigest = {
    workspaceId,
    generatedAt: now.toISOString(),
    lineCount: live.length,
    headline: digestHeadline(live.length, counts),
    attention: {
      anchor: counts.anchor_candidate ?? 0,
      okr: counts.okr_candidate ?? 0,
      dirty: counts.dirty ?? 0,
      split: counts.split_review ?? 0,
    },
    hot,
    forgotten,
    contradictions,
    highestConfidentiality: highest([
      ...hot.map((x) => x.confidentiality),
      ...forgotten.map((x) => x.confidentiality),
      ...contradictions.map((x) => x.confidentiality),
    ]),
  };
  return digest;
}

const hoursLabel = (h: number) => (h < 24 ? `${Math.round(h)}h 前` : `${Math.round(h / 24)} 天前`);
const tierLabel = { high: '高', mid: '中', low: '低' } as const;

/** 飞书卡片：标题栏 = `<工作区名> · 知识看板日报 · <日期>`，正文 = 昨日信号三分类 */
export function buildKnowledgeDailyDigestCard(
  digest: KnowledgeDailyDigest,
  opts: { appBaseUrl?: string | null; workspaceName?: string | null; timezoneLabel?: string } = {},
): Record<string, unknown> {
  const tz = opts.timezoneLabel ?? 'Australia/Sydney';
  const dateLabel = digest.generatedAt.slice(0, 10);
  const hasContent = digest.hot.length + digest.forgotten.length + digest.contradictions.length > 0;

  const hotLines = digest.hot.map(
    (x) =>
      `**${clip(x.label, 24)}** ${x.score5} · ${x.memberCount} 条证据 · 最近 ${x.ageHours != null ? hoursLabel(x.ageHours) : '—'}`,
  );
  const forgottenLines = digest.forgotten.map(
    (x) => `**${clip(x.label, 24)}** ${x.ageHours != null ? Math.round((x.ageHours * 10) / 24) / 10 : '—'} 天无新证据（${tierLabel[x.tier]}档 · ${x.score5}）`,
  );
  const contraLines = digest.contradictions.map((c) =>
    [
      `**${clip(c.subject, 18)} · ${clip(c.predicate, 14)}**`,
      `${clip(c.objectA, 20)} ⇄ ${clip(c.objectB, 20)}${c.objectCount > 2 ? `（共 ${c.objectCount} 种口径）` : ''}`,
    ].join('\n'),
  );

  const section = (title: string, empty: string, lines: string[]) => [
    { tag: 'hr' },
    { tag: 'div', text: { tag: 'lark_md', content: [title, ...(lines.length ? lines : [empty])].join('\n') } },
  ];

  const elements: Array<Record<string, unknown>> = [
    { tag: 'div', text: { tag: 'lark_md', content: digest.headline ?? `${digest.lineCount} 条故事线` } },
    ...section(
      `**🔥 高热** · 最近 ${HOT_WINDOW_H} 小时有新证据`,
      '_窗口内无新证据_',
      hotLines,
    ),
    ...section(
      `**🕳️ 遗忘事项** · ≥${FORGOTTEN_DAYS} 天无新证据`,
      '_暂无遗忘事项_',
      forgottenLines,
    ),
    ...section('**⚔️ 内在矛盾** · 同一事实的不同口径', '_未发现口径冲突_', contraLines),
    {
      tag: 'note',
      elements: [
        {
          tag: 'plain_text',
          content: `待处理：强候选 ${digest.attention.anchor} · OKR ${digest.attention.okr} · 脏归属 ${digest.attention.dirty} · 疑似分裂 ${digest.attention.split} | 密级：${digest.highestConfidentiality} | 时区：${tz}`,
        },
      ],
    },
  ];

  if (opts.appBaseUrl) {
    const clean = opts.appBaseUrl.replace(/\/$/, '');
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '打开知识看板 /kb →' },
          type: 'primary',
          url: `${clean}/kb`,
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '故事线诊断 →' },
          type: 'default',
          url: `${clean}/knowledge/storylines`,
        },
      ],
    });
  }

  return {
    msg_type: 'interactive',
    card: {
      header: {
        title: {
          tag: 'plain_text',
          content: [opts.workspaceName, '知识看板日报', dateLabel].filter(Boolean).join(' · '),
        },
        template: hasContent ? 'green' : 'grey',
      },
      elements,
    },
  };
}

/** 日报外发条目：故事线继承成员证据的最高密级；矛盾对继承来源资产的最高密级 */
export function collectDigestEgressItems(digest: KnowledgeDailyDigest): EgressItem[] {
  const map = new Map<string, EgressItem>();
  const add = (item: EgressItem) => {
    const prev = map.get(item.id);
    if (!prev || rankOf(prev.confidentiality) < rankOf(item.confidentiality)) map.set(item.id, item);
  };
  for (const x of [...digest.hot, ...digest.forgotten]) {
    add({ id: `kb:line:${x.key}`, confidentiality: x.confidentiality, label: x.label });
  }
  for (const c of digest.contradictions) {
    add({ id: c.key, confidentiality: c.confidentiality, label: `${c.subject} · ${c.predicate}` });
  }
  return [...map.values()];
}

export class KnowledgeDigestPushError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * 按工作区解析日报目的地：显式 chatId 优先，其次绑定解析（环境 chatId 匹配 / DB override / DB default），
 * 兑底取该工作区的第一个绑定群。与 CEO 每日焦点共用 CEO_DAILY_PUSH_BINDINGS。
 */
export async function resolveDigestDestination(
  db: DatabaseAdapter,
  workspaceId: string,
  explicitChatId?: string | null,
): Promise<{ ref: string | null; chatId: string } | null> {
  if (explicitChatId) return { ref: null, chatId: explicitChatId };
  const local = boundDestinations(workspaceId);
  if (local.size === 0) return null;
  let refs: { overrideRef?: string | null; defaultRef?: string | null } = { overrideRef: null, defaultRef: null };
  try {
    refs = await readPushRefs(db, workspaceId);
  } catch {
    /* DB 不可用时只用环境匹配/首个绑定 */
  }
  const envChat = process.env.KB_FEISHU_DAILY_CHAT_ID ?? process.env.CEO_FEISHU_DAILY_CHAT_ID;
  // envChat 走 env 参数做绑定匹配（匹配不到再落到 override/default），不能作为显式请求目标
  const chosen =
    resolveDailyDestination(local, refs, {}, { chatId: envChat }) ?? null;
  if (chosen && 'chatId' in chosen.address && chosen.address.chatId) {
    return { ref: chosen.ref ?? null, chatId: chosen.address.chatId };
  }
  for (const [ref, addr] of local) {
    if ('chatId' in addr && addr.chatId) return { ref, chatId: addr.chatId };
  }
  return null;
}

export interface KnowledgeDigestPushOptions {
  workspaceId: string;
  digest: KnowledgeDailyDigest;
  chatId?: string | null;
  useLarkCli?: boolean;
  larkCliBin?: string;
  destinationLabel?: string | null;
  actorId?: string | null;
  dryRun?: boolean;
  appBaseUrl?: string | null;
  workspaceName?: string | null;
  larkCliRunner?: (args: { chatId: string; cardJson: string; idempotencyKey: string }) => Promise<{ messageId: string | null }>;
  publishToOutbox?: boolean;
}

export interface KnowledgeDigestPushResult {
  gate: EgressCheckResult;
  mode: 'lark_cli' | 'dry_run';
  destination: string;
  dryRun: boolean;
  delivered: boolean;
  messageId: string | null;
  card: Record<string, unknown>;
  buckets: { hot: number; forgotten: number; contradictions: number };
}

export async function pushKnowledgeDigestToFeishu(
  db: DatabaseAdapter,
  opts: KnowledgeDigestPushOptions,
): Promise<KnowledgeDigestPushResult> {
  const items = collectDigestEgressItems(opts.digest);
  const chatId = (opts.chatId ?? process.env.KB_FEISHU_DAILY_CHAT_ID ?? process.env.CEO_FEISHU_DAILY_CHAT_ID ?? '').trim();
  const useLarkCli = opts.useLarkCli ?? true;
  const mode: 'lark_cli' | 'dry_run' = opts.dryRun || !(chatId && useLarkCli) ? 'dry_run' : 'lark_cli';
  if (mode === 'dry_run' && !opts.dryRun) {
    throw new KnowledgeDigestPushError(409, '缺少飞书目的地（--chat 或 KB_FEISHU_DAILY_CHAT_ID / CEO_FEISHU_DAILY_CHAT_ID）');
  }
  const destination = opts.destinationLabel || (chatId ? `feishu:chat:${chatId}` : 'feishu:dry-run');
  const workspaceName = opts.workspaceName !== undefined ? opts.workspaceName : await resolveWorkspaceName(db, opts.workspaceId);
  const card = buildKnowledgeDailyDigestCard(opts.digest, {
    appBaseUrl: opts.appBaseUrl,
    workspaceName,
  });

  const payloadSummary = createHash('sha256')
    .update(
      JSON.stringify([
        opts.workspaceId,
        opts.actorId,
        { chatId },
        card,
        items.map((i) => [i.id, i.confidentiality]).sort(),
      ]),
    )
    .digest('hex');

  const { gate, result } = await enforceEgressGate(
    db,
    {
      workspaceId: opts.workspaceId,
      channel: 'feishu' as const,
      destination,
      items,
      payloadSummary,
      actorId: opts.actorId ?? null,
    },
    async () => {
      if (mode === 'dry_run') return { delivered: false, httpStatus: null, messageId: null };
      const cardJson = JSON.stringify(card.card ?? card);
      const idempotencyKey = `kb-daily-${opts.digest.generatedAt.slice(0, 10)}-${opts.workspaceId.slice(0, 8)}`;
      const res = opts.larkCliRunner
        ? await opts.larkCliRunner({ chatId, cardJson, idempotencyKey })
        : await sendViaLarkCli({
            bin: opts.larkCliBin || process.env.LARK_CLI_BIN || 'lark-cli',
            chatId,
            cardJson,
            idempotencyKey,
          });
      if (opts.publishToOutbox !== false) {
        await publishOutboxEvent(db, {
          workspaceId: opts.workspaceId,
          type: KB_DAILY_DIGEST_PUSHED_EVENT,
          payload: {
            mode,
            destination,
            messageId: res.messageId,
            buckets: {
              hot: opts.digest.hot.length,
              forgotten: opts.digest.forgotten.length,
              contradictions: opts.digest.contradictions.length,
            },
            highestConfidentiality: opts.digest.highestConfidentiality,
          },
        }).catch(() => {
          /* best effort */
        });
      }
      return { delivered: true, httpStatus: 200, messageId: res.messageId };
    },
  );

  return {
    gate,
    mode,
    destination,
    dryRun: mode === 'dry_run',
    delivered: result.delivered,
    messageId: result.messageId,
    card,
    buckets: {
      hot: opts.digest.hot.length,
      forgotten: opts.digest.forgotten.length,
      contradictions: opts.digest.contradictions.length,
    },
  };
}
