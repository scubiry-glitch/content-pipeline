import { planningDay } from './calendar.js';
import { createHash } from 'node:crypto';
import { egressPayloadHash } from '../../../kernel/egress/index.js';
import { dailyFocusReport, type FocusModel } from './dailyFocusReport.js';
import { boundDestinations, DailyPushError, readPushRefs, resolveDailyDestination } from './dailyPushSettings.js';
// api/src/modules/ceo/planning/feishuPush.ts
// 飞书每日焦点推送 & Markdown 导出（统一经由 kernel/egress 门禁 + OutboxEventBus，ADR-006 P3.2 / P3.3）
// 支持两种飞书通道：
//   1) 飞书开放平台应用机器人（FEISHU_APP_ID + FEISHU_APP_SECRET + chat_id，如 oc_xxx）
//   2) 飞书自定义群机器人 Webhook（CEO_FEISHU_DAILY_WEBHOOK_URL）

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseAdapter } from '../types.js';
import {
  enforceEgressGate,
  publish as publishOutboxEvent,
  type EgressCheckResult,
  type EgressItem,
} from '../../../kernel/index.js';
import type { PlanningBundle } from './types.js';
import { FLAGSHIP_ROOM_SPECS, getRoomsPulse, type RoomPulseItem, type RoomsPulseResult } from '../rooms/pulse.js';

const execFileAsync = promisify(execFile);

export const CEO_DAILY_PUSHED_EVENT = 'ceo.planning.daily_pushed';

const ROOM_CN_LABELS: Record<string, string> = {
  compass: '罗盘',
  boardroom: '董事会',
  tower: '指挥塔',
  'war-room': '作战室',
  situation: '态势室',
  balcony: '阳台',
};

const ROOM_EMOJI: Record<string, string> = {
  compass: '🧭',
  boardroom: '🏛️',
  tower: '🎯',
  'war-room': '⚔️',
  situation: '🌍',
  balcony: '🧘',
};

/** 生成时间 → 相对天数标签（今天/昨天/N 天前；空或解析失败返回 null） */
function pulseAgeLabel(generatedAt: string | null, now: Date): string | null {
  if (!generatedAt) return null;
  const t = new Date(generatedAt).getTime();
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now.getTime() - t) / 86_400_000);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  return `${days} 天前`;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 工作区显示名（卡片标题栏用）：best-effort 查询，失败返回 null */
export async function resolveWorkspaceName(db: DatabaseAdapter, workspaceId: string): Promise<string | null> {
  try {
    const r = await db.query('SELECT name FROM workspaces WHERE id=$1', [workspaceId]);
    return ((r.rows?.[0] as { name?: string } | undefined)?.name) ?? null;
  } catch {
    return null;
  }
}

export interface HardestRoomChallenge {
  room: string;
  roomLabel: string;
  featureName: string;
  headline: string;
  topQuestion?: string | null;
  highSeverityCount?: number;
}

/** 从六室脉冲中挑选 1 条最刺眼、尚未在规划台收口的房间追问（供晨间飞书卡附带） */
export function pickHardestRoomChallenge(pulse: RoomsPulseResult | null | undefined): HardestRoomChallenge | null {
  if (!pulse?.rooms) return null;
  const doneSet = new Set(pulse.doneSourceKeys ?? []);
  const candidates = Object.values(pulse.rooms)
    .filter((item) => {
      if (!item?.headline) return false;
      const key = item.rowId ? `room.${item.room}:${item.rowId}` : `room.${item.room}:latest`;
      return !doneSet.has(key);
    })
    .sort((a, b) => {
      if (b.highSeverityCount !== a.highSeverityCount) return b.highSeverityCount - a.highSeverityCount;
      if (b.findingCount !== a.findingCount) return b.findingCount - a.findingCount;
      return (b.topQuestion ? 1 : 0) - (a.topQuestion ? 1 : 0);
    });
  const top = candidates[0];
  if (!top || !top.headline) return null;
  return {
    room: top.room,
    roomLabel: ROOM_CN_LABELS[top.room] ?? top.room,
    featureName: top.featureName,
    headline: top.headline,
    topQuestion: top.topQuestion ?? null,
    highSeverityCount: top.highSeverityCount,
  };
}

export interface FeishuPushOptions {
  workspaceId: string;
  bundle: PlanningBundle;
  chatId?: string | null;
  appId?: string | null;
  appSecret?: string | null;
  webhookUrl?: string | null;
  destinationRef?: string | null;
  boundDestinationsOnly?: boolean;
  expectedRef?: string;
  confirmationHash?: string;
  scopeId?: string|null;
  reportModel?: FocusModel;
  hardestRoomChallenge?: HardestRoomChallenge | null;
  /** 六房间脉冲（缺省自动 getRoomsPulse；显式传 null 可跳过六格网格） */
  roomsPulse?: RoomsPulseResult | null;
  /** 工作区显示名（卡片标题栏；缺省自动查 workspaces.name） */
  workspaceName?: string | null;
  useLarkCli?: boolean;
  larkCliBin?: string;
  destinationLabel?: string | null;
  actorId?: string | null;
  humanConfirmed?: boolean;
  confirmedBy?: string | null;
  confirmationReason?: string | null;
  dryRun?: boolean;
  appBaseUrl?: string | null;
  fetchFn?: typeof fetch;
  larkCliRunner?: (args: { chatId: string; cardJson: string; idempotencyKey: string }) => Promise<{ messageId: string | null }>;
  publishToOutbox?: boolean;
}

export interface FeishuPushResult {
  destinationSource: 'explicit'|'environment'|'override'|'default'|'none';
  gate: EgressCheckResult;
  mode: 'chat_api' | 'webhook' | 'lark_cli' | 'dry_run';
  destination: string;
  dryRun: boolean;
  delivered: boolean;
  httpStatus: number | null;
  messageId?: string | null;
  card: Record<string, unknown>;
}

export function collectBundleEgressItems(bundle: PlanningBundle): EgressItem[] {
  const map = new Map<string, EgressItem>();
  function add(item:EgressItem) {
    const previous = map.get(item.id);
    if (!previous || item.confidentiality === 'secret' || previous.confidentiality === 'public') map.set(item.id,item);
  }
  for (const f of bundle.dailyFocus) {
    add({id:f.id,confidentiality:f.confidentiality,label:f.title});
    for (const dep of f.dependencies) add({id:dep.id,confidentiality:dep.confidentiality,label:dep.label});
  }
  for (const d of bundle.weeklyReview.decisionChanges) {
    add({ id: d.id, confidentiality: d.confidentiality, label: d.title });
  }
  for (const a of bundle.weeklyReview.falsifiedAssumptions) {
    add({ id: a.id, confidentiality: a.confidentiality, label: a.text });
  }
  for (const item of bundle.weeklyReview.egressItems) add(item);
  return [...map.values()];
}

/** 六房间脉冲 → 两列 column_set（每格：房名 + 棱镜分 / 一句话结论 / 严重度·新鲜度） */
export function roomPulseGridElements(
  rooms: RoomsPulseResult['rooms'] | null | undefined,
  now: Date,
): Array<Record<string, unknown>> {
  if (!rooms) return [];
  const tiles = FLAGSHIP_ROOM_SPECS.map((spec) => {
    const item = rooms[spec.room] as RoomPulseItem | undefined;
    if (!item) return null;
    const emoji = ROOM_EMOJI[spec.room] ?? '•';
    const label = `${emoji} ${ROOM_CN_LABELS[spec.room] ?? spec.room} · ${item.featureName}`;
    const score = item.prismScore != null ? String(item.prismScore) : '—';
    const pulse = item.headline
      ? clip(item.headline, 26)
      : item.loadFailed
        ? '结论读取失败'
        : item.inputHint
        ? `待输入：${clip(item.inputHint, 20)}`
        : '暂无 AI 结论';
    const meta: string[] = [];
    if (item.highSeverityCount > 0) meta.push(`high×${item.highSeverityCount}`);
    const age = pulseAgeLabel(item.generatedAt, now);
    meta.push(item.degraded ? '数据已陈旧' : (age ?? '无数据'));
    return `${label}　**${score}**\n${pulse}\n${meta.join(' · ')}`;
  }).filter((t): t is string => t !== null);
  if (tiles.length === 0) return [];
  const half = Math.ceil(tiles.length / 2);
  const col = (items: string[]) => ({
    tag: 'column',
    width: 'weighted',
    weight: 1,
    vertical_align: 'top',
    elements: items.map((content) => ({ tag: 'div', text: { tag: 'lark_md', content } })),
  });
  return [
    {
      tag: 'column_set',
      flex_mode: 'bisect',
      columns: [col(tiles.slice(0, half)), col(tiles.slice(half))],
    },
  ];
}

export function buildFeishuDailyFocusCard(
  bundle: PlanningBundle,
  opts: {
    appBaseUrl?: string | null;
    timezoneLabel?: string;
    report?: Awaited<ReturnType<typeof dailyFocusReport>>;
    hardestRoomChallenge?: HardestRoomChallenge | null;
    rooms?: RoomsPulseResult['rooms'] | null;
    workspaceName?: string | null;
    now?: Date;
  } = {},
): Record<string, unknown> {
  const tz = opts.timezoneLabel ?? 'Australia/Sydney';
  const now = opts.now ?? new Date();
  const dateLabel = planningDay(bundle.generatedAt);
  const confidenceLabel = {low:'低',medium:'中',high:'高'};
  // 焦点条目压缩为「一行主文 + 一行动作」：rationale / 依据下沉到规划台，卡片高度可控
  const focusLines = opts.report?.items.length ? opts.report.items.map(f =>
    `**${f.rank}. [${f.priority}] ${f.title}**${f.basisChanged ? ' · 依据已变化' : ''}\n→ ${f.action} · ${confidenceLabel[f.confidence]}置信`
  ) :
    bundle.dailyFocus.length > 0
      ? bundle.dailyFocus.map(
          (f) =>
            `**${f.rank}. [${f.priority}] ${f.title}**${f.basisChanged ? ' ⚠️ _依据已变化_' : ''}\n` +
            `→ 建议动作：${f.actionHint}`,
        )
      : ['今日账本无高优阻塞项，可按既定节奏推进。'];

  const sc = bundle.weeklyReview.commitmentScorecard;
  const elements: Array<Record<string, unknown>> = [
    { tag: 'div', text: { tag: 'lark_md', content: [opts.report?.headline,bundle.weeklyReview.headline].filter(Boolean).join('\n') } },
    { tag: 'hr' },
    { tag: 'div', text: { tag: 'lark_md', content: focusLines.join('\n\n') } },
  ];

  const roomGrid = roomPulseGridElements(opts.rooms, now);
  if (roomGrid.length > 0) {
    elements.push(
      { tag: 'hr' },
      { tag: 'div', text: { tag: 'lark_md', content: '**六房间脉冲**（棱镜分 · 最新结论）' } },
      ...roomGrid,
    );
  }

  if (opts.hardestRoomChallenge?.headline) {
    const ch = opts.hardestRoomChallenge;
    const challengeLines = [
      `**🔥 六室最刺眼追问 · ${ch.roomLabel}（${ch.featureName}）**`,
      `- ${ch.headline}`,
      ...(ch.topQuestion ? [`- 追问：${ch.topQuestion}`] : []),
    ];
    elements.push(
      { tag: 'hr' },
      { tag: 'div', text: { tag: 'lark_md', content: challengeLines.join('\n') } },
    );
  }

  elements.push(
    { tag: 'hr' },
    {
      tag: 'note',
      elements: [
        {
          tag: 'plain_text',
          content: `承诺盘点：总 ${sc.total} · 兑现 ${sc.done} · 逾期 ${sc.slipped} · 有风险 ${sc.atRisk} | 密级：${bundle.highestConfidentiality} | 时区：${tz}`,
        },
      ],
    },
  );

  if (opts.appBaseUrl) {
    const clean = opts.appBaseUrl.replace(/\/$/, '');
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '规划台下钻 →' },
          type: 'primary',
          url: `${clean}/ceo/internal/ceo/planning`,
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '六房间总览 →' },
          type: 'default',
          url: `${clean}/ceo/internal/ceo`,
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
          // 标题栏写成工作区域：`<工作区名> · 每日焦点 · <日期>`
          content: [opts.workspaceName, '每日焦点', dateLabel].filter(Boolean).join(' · '),
        },
        template: bundle.dailyFocus.some((f) => f.priority === 'P0') ? 'orange' : 'wathet',
      },
      elements,
    },
  };
}

/** 周末/周五阳台反思提醒卡片（把阳台「三个问题」主动推到用户面前，形成 3 分钟周反思节律） */
export function buildFeishuWeeklyBalconyCard(opts: {
  weekStart: string;
  headline: string | null;
  questions: Array<{ q?: string; question?: string; why?: string; basis?: string }>;
  appBaseUrl?: string | null;
}): Record<string, unknown> {
  const qs = opts.questions
    .map((item) => ({
      q: String(item.q ?? item.question ?? '').trim(),
      why: String(item.why ?? item.basis ?? '').trim(),
    }))
    .filter((item) => item.q.length > 0)
    .slice(0, 3);

  const qLines = qs.length > 0
    ? qs.map((item, idx) => `**${idx + 1}. ${item.q}**${item.why ? `\n  - 依据：${item.why}` : ''}`)
    : ['本周尚未生成苏格拉底三问，可先进入阳台房间留下一句本周反思。'];

  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: opts.headline
          ? `**本周阳台观察**：${opts.headline}`
          : '**本周阳台反思**：花 3 分钟，只回答眼前最让你停顿的一问。',
      },
    },
    { tag: 'hr' },
    { tag: 'div', text: { tag: 'lark_md', content: qLines.join('\n\n') } },
    { tag: 'hr' },
    {
      tag: 'note',
      elements: [
        {
          tag: 'plain_text',
          content: `周起始：${opts.weekStart} · 写完一句话反思，下周阳台与规划台会自动接续`,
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
          text: { tag: 'plain_text', content: '去阳台回答这一问 →' },
          type: 'primary',
          url: `${clean}/ceo/internal/ceo/balcony`,
        },
      ],
    });
  }

  return {
    msg_type: 'interactive',
    card: {
      header: {
        title: { tag: 'plain_text', content: `周末阳台 · 三个问题（${opts.weekStart}）` },
        template: 'indigo',
      },
      elements,
    },
  };
}

async function sendViaFeishuChatApi(
  doFetch: typeof fetch,
  args: { appId: string; appSecret: string; chatId: string; card: Record<string, unknown> },
): Promise<{ httpStatus: number; messageId: string | null }> {
  const tokenRes = await doFetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: args.appId, app_secret: args.appSecret }),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    tenant_access_token?: string;
  };
  if (!tokenRes.ok || !tokenJson.tenant_access_token) {
    throw new Error(`Feishu tenant_access_token failed (HTTP ${tokenRes.status}, code=${tokenJson.code ?? 'n/a'}): ${tokenJson.msg ?? ''}`);
  }

  const msgRes = await doFetch('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenJson.tenant_access_token}`,
    },
    body: JSON.stringify({
      receive_id: args.chatId,
      msg_type: 'interactive',
      content: JSON.stringify(args.card.card ?? args.card),
    }),
  });
  const msgJson = (await msgRes.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    data?: { message_id?: string };
  };
  if (!msgRes.ok || (msgJson.code !== undefined && msgJson.code !== 0)) {
    throw new Error(`Feishu im/v1/messages failed (HTTP ${msgRes.status}, code=${msgJson.code ?? 'n/a'}): ${msgJson.msg ?? ''}`);
  }
  return { httpStatus: msgRes.status, messageId: msgJson.data?.message_id ?? null };
}

export async function sendViaLarkCli(args: {
  bin: string;
  chatId: string;
  cardJson: string;
  idempotencyKey: string;
}): Promise<{ messageId: string | null }> {
  const { stdout } = await execFileAsync(
    args.bin,
    [
      'im',
      '+messages-send',
      '--as',
      'bot',
      '--chat-id',
      args.chatId,
      '--msg-type',
      'interactive',
      '--content',
      args.cardJson,
      '--idempotency-key',
      args.idempotencyKey.slice(0, 50),
      '--format',
      'json',
    ],
    { timeout: 20_000 },
  );
  const parsed = JSON.parse(stdout || '{}') as {
    ok?: boolean;
    error?: { message?: string };
    data?: { message_id?: string };
  };
  if (parsed.ok === false) {
    throw new Error(`lark-cli send failed: ${parsed.error?.message ?? stdout.slice(0, 200)}`);
  }
  return { messageId: parsed.data?.message_id ?? null };
}

export async function pushDailyFocusToFeishu(
  db: DatabaseAdapter,
  opts: FeishuPushOptions,
): Promise<FeishuPushResult> {
  const items = collectBundleEgressItems(opts.bundle);

  const bound = opts.boundDestinationsOnly ?? (opts.destinationRef !== undefined || opts.expectedRef !== undefined);
  const selected = bound
    ? resolveDailyDestination(boundDestinations(opts.workspaceId), await readPushRefs(db, opts.workspaceId), opts)
    : null;
  if (bound && !selected && !opts.dryRun) throw new DailyPushError(409, '当前工作区未配置日报目的地');
  if (opts.expectedRef && selected?.ref !== opts.expectedRef)
    throw new DailyPushError(409, '日报目的地已变更，请刷新后再发送');
  const report = bound || opts.reportModel ? await dailyFocusReport(opts.bundle, opts.reportModel) : undefined;
  const roomsPulse = opts.roomsPulse !== undefined
    ? opts.roomsPulse
    : await getRoomsPulse(db, opts.workspaceId).catch(() => null);
  const hardestRoomChallenge = opts.hardestRoomChallenge !== undefined
    ? opts.hardestRoomChallenge
    : (roomsPulse ? pickHardestRoomChallenge(roomsPulse) : null);
  const workspaceName = opts.workspaceName !== undefined ? opts.workspaceName : await resolveWorkspaceName(db, opts.workspaceId);
  const card = buildFeishuDailyFocusCard(opts.bundle, {
    appBaseUrl: opts.appBaseUrl,
    report,
    hardestRoomChallenge,
    rooms: roomsPulse?.rooms ?? null,
    workspaceName,
  });
  const address = selected?.address;
  const chatId = bound
    ? (address && 'chatId' in address ? address.chatId : '')
    : (opts.chatId ?? process.env.CEO_FEISHU_DAILY_CHAT_ID ?? '').trim();
  const webhookUrl = bound
    ? (address && 'webhookUrl' in address ? address.webhookUrl : '')
    : (opts.webhookUrl ?? process.env.CEO_FEISHU_DAILY_WEBHOOK_URL ?? '').trim();
  const appId = (opts.appId ?? process.env.FEISHU_APP_ID ?? process.env.LARK_APP_ID ?? '').trim();
  const appSecret = (opts.appSecret ?? process.env.FEISHU_APP_SECRET ?? process.env.LARK_APP_SECRET ?? '').trim();
  const useLarkCli = Boolean(
    opts.useLarkCli ?? (process.env.CEO_FEISHU_TRANSPORT === 'lark_cli' || (chatId && !appId && !webhookUrl)),
  );

  const canChatApi = Boolean(chatId && appId && appSecret);
  const canWebhook = Boolean(webhookUrl);
  const canLarkCli = Boolean(chatId && useLarkCli);
  const mode: 'chat_api' | 'webhook' | 'lark_cli' | 'dry_run' =
    opts.dryRun ? 'dry_run' : canChatApi ? 'chat_api' : canWebhook ? 'webhook' : canLarkCli ? 'lark_cli' : 'dry_run';
  const destination = bound
    ? (selected ? 'feishu:' + selected.ref : 'feishu:dry-run')
    : opts.destinationLabel || (chatId ? 'feishu:chat:' + chatId : webhookUrl ? 'feishu:webhook' : 'feishu:dry-run');
  if (bound && !opts.dryRun && mode === 'dry_run') throw new DailyPushError(409,'当前工作区的日报发送通道未就绪');

  const payloadSummary = createHash('sha256').update(JSON.stringify([opts.workspaceId,opts.scopeId,opts.actorId,address ?? {chatId,webhookUrl},opts.bundle.memberHash,card,items.map(i=>[i.id,i.confidentiality]).sort()])).digest('hex');
  const gateInput = {
      workspaceId: opts.workspaceId,
      channel: 'feishu' as const,
      destination,
      items,
      payloadSummary,
      actorId: opts.actorId ?? null,
      humanConfirmed: opts.humanConfirmed,
      confirmedBy: opts.confirmedBy ?? null,
      confirmationReason: opts.confirmationReason ?? null,
  };
  if (opts.confirmationHash && opts.confirmationHash !== egressPayloadHash(gateInput)) throw new DailyPushError(409,'日报内容或目的地已变更，请重新确认');
  const { gate, result } = await enforceEgressGate(
    db,gateInput,
    async () => {
      if (mode === 'dry_run') {
        return { delivered: false, httpStatus: null, messageId: null };
      }
      const doFetch = opts.fetchFn ?? globalThis.fetch;
      let httpStatus: number;
      let messageId: string | null = null;

      if (mode === 'chat_api') {
        const res = await sendViaFeishuChatApi(doFetch, { appId, appSecret, chatId, card });
        httpStatus = res.httpStatus;
        messageId = res.messageId;
      } else if (mode === 'lark_cli') {
        const cardJson = JSON.stringify(card.card ?? card);
        const idempotencyKey = `ceo-daily-${planningDay(opts.bundle.generatedAt)}-${opts.bundle.memberHash.slice(0, 12)}`;
        const res = opts.larkCliRunner
          ? await opts.larkCliRunner({ chatId, cardJson, idempotencyKey })
          : await sendViaLarkCli({
              bin: opts.larkCliBin || process.env.LARK_CLI_BIN || 'lark-cli',
              chatId,
              cardJson,
              idempotencyKey,
            });
        httpStatus = 200;
        messageId = res.messageId;
      } else {
        const resp = await doFetch(webhookUrl, {
          method: 'POST',
          redirect:'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(card),
        });
        const receipt = await resp.json().catch(()=>null) as {code?:number;StatusCode?:number}|null;
        if (!resp.ok || (receipt?.code ?? receipt?.StatusCode) !== 0) throw new DailyPushError(502,'飞书 Webhook 未确认收件');
        httpStatus = resp.status;
      }

      if (opts.publishToOutbox !== false) {
        await publishOutboxEvent(db, {
          workspaceId: opts.workspaceId,
          type: CEO_DAILY_PUSHED_EVENT,
          payload: {
            mode,
            destination,
            messageId,
            memberHash: opts.bundle.memberHash,
            focusCount: opts.bundle.dailyFocus.length,
            highestConfidentiality: opts.bundle.highestConfidentiality,
          },
        }).catch(() => { /* best effort in unit mocks */ });
      }
      return { delivered: true, httpStatus, messageId };
    },
  );

  return {
    gate,
    mode,
    destination,
    destinationSource:selected?.source ?? 'none',
    dryRun: mode === 'dry_run',
    delivered: result.delivered,
    httpStatus: result.httpStatus,
    messageId: result.messageId,
    card,
  };
}

export async function exportPlanningMarkdown(
  db: DatabaseAdapter,
  opts: {
    workspaceId: string;
    bundle: PlanningBundle;
    actorId?: string | null;
    humanConfirmed?: boolean;
    confirmedBy?: string | null;
    confirmationReason?: string | null;
  },
): Promise<{ gate: EgressCheckResult; filename: string; markdown: string }> {
  const filename = `weekly-review-${opts.bundle.weeklyReview.weekStart}.md`;
  const items = collectBundleEgressItems(opts.bundle);

  const { gate, result } = await enforceEgressGate(
    db,
    {
      workspaceId: opts.workspaceId,
      channel: 'markdown_export',
      destination: filename,
      items,
      payloadSummary: `${filename}|${opts.bundle.memberHash}`,
      actorId: opts.actorId ?? null,
      humanConfirmed: opts.humanConfirmed,
      confirmedBy: opts.confirmedBy ?? null,
      confirmationReason: opts.confirmationReason ?? null,
    },
    async () => opts.bundle.weeklyReview.markdown,
  );

  return { gate, filename, markdown: result };
}
