import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readMomentDailyPushConfig } from '../../../config/momentDailyPush.js';
import {
  evaluateEgressGate,
  type EgressCheckResult,
  type EgressDbLike,
} from '../../../kernel/egress/index.js';
import { publish as publishOutboxEvent, type OutboxQueryClient } from '../../../kernel/events/index.js';
import type { InfographicRenderer } from '../infographics/renderer.js';
import { ensureMomentCardArt } from './cardArt.js';
import { meetingJoin, revision, sourceAt, sourceType, visible } from './sources.js';
import { momentKindLabels, type MomentKind } from './types.js';

export const MOMENT_DAILY_PUSHED_EVENT = 'cl.moment.daily_pushed';

const KIND_STYLE: Readonly<Record<MomentKind, { icon: string; template: string }>> = Object.freeze({
  glimmer: { icon: '🌤️', template: 'orange' },
  letter: { icon: '✉️', template: 'wathet' },
  echo: { icon: '🌊', template: 'indigo' },
  highlight: { icon: '🌱', template: 'turquoise' },
});

export interface MomentCardInput {
  id: string;
  kind: MomentKind;
  sourceType: 'meeting' | 'document';
  sourceId: string;
  sourceTitle: string;
  sourceAt: Date | string | null;
  title: string;
  quote: string;
  body: string;
  turn: number | null;
}

export interface MomentDailyPushOptions {
  workspaceId: string;
  workspaceName?: string | null;
  chatId?: string | null;
  destinationLabel?: string | null;
  appId?: string | null;
  appSecret?: string | null;
  larkCliBin?: string;
  now?: Date;
  pushDay?: string;
  timeZone?: string;
  actorId?: string | null;
  appBaseUrl?: string | null;
  includeArt?: boolean;
  artRenderer?: InfographicRenderer | null;
  manual?: boolean;
  preferredKind?: MomentKind;
  dryRun?: boolean;
  fetchFn?: typeof fetch;
  publishToOutbox?: boolean;
}

export interface MomentDailyPushResult {
  delivered: boolean;
  dryRun: boolean;
  pushDay: string;
  destination: string;
  momentId: string | null;
  messageId: string | null;
  skippedReason?: 'no_destination' | 'already_pushed_today' | 'no_unpushed_moment' | 'egress_blocked';
  gate?: EgressCheckResult;
  card?: Record<string, unknown>;
}

const CJK_SUPP_MAP: Readonly<Record<string, string>> = Object.freeze({
  '⺂': '乛', '⺇': '几', '⺞': '歹', '⺟': '母', '⺠': '民', '⺡': '氵', '⺰': '纟',
  '⻁': '虎', '⻄': '西', '⻅': '见', '⻆': '角', '⻈': '讠', '⻉': '贝', '⻋': '车',
  '⻓': '长', '⻔': '门', '⻘': '青', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食',
  '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻨': '麦', '⻩': '黄',
  '⻬': '齐', '⻮': '齿', '⻰': '龙',
});

/** 仅清洗卡片展示用的 PDF 康熙/CJK 部首与多余空白，不回写原表 quote */
function cleanDisplayText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[\u2e80-\u2fdf]/gu, (ch) => CJK_SUPP_MAP[ch] ?? ch.normalize('NFKC'))
    .replace(/([：:，,（(])\s+/gu, '$1')
    .replace(/\s+([）)，,。！？])/gu, '$1')
    .replace(/"\s*([^"]+?)\s*"/gu, '“$1”')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function momentPushClock(
  now = new Date(),
  timeZone = readMomentDailyPushConfig().timeZone,
): { day: string; hour: number; minute: number; timeZone: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    day: `${pick('year')}-${pick('month')}-${pick('day')}`,
    hour: Number(pick('hour')),
    minute: Number(pick('minute')),
    timeZone,
  };
}

/** 北京时间每日 08:30–09:29 窗口（含周末），配合 10 分钟定时轮询与跨重启账本幂等 */
export function isMomentPushWindow(
  now = new Date(),
  timeZone = readMomentDailyPushConfig().timeZone,
): boolean {
  const { hour, minute } = momentPushClock(now, timeZone);
  return (hour === 8 && minute >= 30) || (hour === 9 && minute < 30);
}

export function buildMomentFeishuCard(
  moment: MomentCardInput,
  opts: {
    workspaceName?: string | null;
    pushDay: string;
    appBaseUrl?: string | null;
    imageKey?: string | null;
  },
): Record<string, unknown> {
  const label = momentKindLabels[moment.kind];
  const style = KIND_STYLE[moment.kind];
  const title = cleanDisplayText(moment.title);
  const quote = cleanDisplayText(moment.quote);
  const body = cleanDisplayText(moment.body);
  const sourceTitle = cleanDisplayText(moment.sourceTitle) || (moment.sourceType === 'meeting' ? '会议记录' : '知识库文档');
  const isoDate =
    moment.sourceAt instanceof Date
      ? moment.sourceAt.toISOString().slice(0, 10)
      : typeof moment.sourceAt === 'string' && Number.isFinite(Date.parse(moment.sourceAt))
        ? moment.sourceAt.slice(0, 10)
        : null;

  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'note',
      elements: [
        {
          tag: 'plain_text',
          content: [opts.workspaceName?.trim(), '每日一笺', opts.pushDay].filter(Boolean).join(' · '),
        },
      ],
    },
  ];

  if (opts.imageKey) {
    elements.push({
      tag: 'img',
      img_key: opts.imageKey,
      alt: { tag: 'plain_text', content: label },
      mode: 'fit_horizontal',
    });
  }

  elements.push({
    tag: 'div',
    text: { tag: 'lark_md', content: `> 「${quote}」` },
  });

  if (body && body !== quote) {
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: body },
    });
  }

  const provenance = [
    `出处：${sourceTitle}`,
    moment.sourceType === 'meeting' ? (moment.turn != null ? '发言原话' : '会议逐字稿') : '文档原句',
    isoDate,
  ]
    .filter(Boolean)
    .join(' · ');

  elements.push(
    { tag: 'hr' },
    {
      tag: 'note',
      elements: [{ tag: 'plain_text', content: provenance }],
    },
  );

  const base = (opts.appBaseUrl ?? '').trim().replace(/\/$/, '');
  if (base) {
    const sourceUrl =
      moment.sourceType === 'meeting'
        ? `${base}/meeting/${encodeURIComponent(moment.sourceId)}/c?tab=transcript${
            Number.isInteger(moment.turn) && moment.turn! >= 0 ? `&turn=${moment.turn}` : ''
          }`
        : `${base}/assets/${encodeURIComponent(moment.sourceId)}#moment=${encodeURIComponent(moment.id)}`;
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '查看原文出处 →' },
          type: 'primary',
          url: sourceUrl,
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '翻阅全部信笺 →' },
          type: 'default',
          url: `${base}/home-preview/moments`,
        },
      ],
    });
  }

  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: {
          tag: 'plain_text',
          content: `${style.icon} ${label}｜${title && title !== quote ? title : label}`,
        },
        template: style.template,
      },
      elements,
    },
  };
}

async function fetchTenantToken(doFetch: typeof fetch, appId: string, appSecret: string): Promise<string> {
  const res = await doFetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; tenant_access_token?: string };
  if (!res.ok || !json.tenant_access_token) {
    throw new Error(`Feishu token failed (${res.status}/${json.code ?? 'n/a'}): ${json.msg ?? ''}`);
  }
  return json.tenant_access_token;
}

async function tryUploadArtImage(
  doFetch: typeof fetch,
  token: string,
  mimeType: string,
  bytes: Buffer,
): Promise<string | null> {
  try {
    const ext = mimeType === 'image/jpeg' ? 'jpg' : 'png';
    const form = new FormData();
    form.set('image_type', 'message');
    form.set('image', new Blob([new Uint8Array(bytes)], { type: mimeType }), `moment.${ext}`);
    const res = await doFetch('https://open.feishu.cn/open-apis/im/v1/images', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as { code?: number; data?: { image_key?: string } };
    if (!res.ok || json.code !== 0 || !json.data?.image_key) return null;
    return json.data.image_key;
  } catch {
    return null;
  }
}

async function sendInteractiveCardViaApp(
  doFetch: typeof fetch,
  token: string,
  chatId: string,
  uuid: string,
  card: Record<string, unknown>,
): Promise<string | null> {
  const res = await doFetch('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      receive_id: chatId,
      msg_type: 'interactive',
      content: JSON.stringify(card.card ?? card),
      uuid,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; data?: { message_id?: string } };
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    throw new Error(`Feishu message send failed (${res.status}/${json.code ?? 'n/a'}): ${json.msg ?? ''}`);
  }
  return json.data?.message_id ?? null;
}

async function sendInteractiveCardViaLarkCli(
  bin: string,
  chatId: string,
  idempotencyKey: string,
  card: Record<string, unknown>,
): Promise<string | null> {
  const { execFile } = await import('node:child_process');
  const execFileAsync = promisify(execFile);
  const { stdout } = await execFileAsync(
    bin,
    [
      'im',
      '+messages-send',
      '--as',
      'bot',
      '--chat-id',
      chatId,
      '--msg-type',
      'interactive',
      '--content',
      JSON.stringify(card.card ?? card),
      '--idempotency-key',
      idempotencyKey.slice(0, 50),
      '--format',
      'json',
    ],
    { timeout: 20_000 },
  );
  const parsed = JSON.parse(stdout || '{}') as { ok?: boolean; error?: { message?: string }; data?: { message_id?: string } };
  if (parsed.ok === false) {
    throw new Error(`lark-cli send failed: ${parsed.error?.message ?? stdout.slice(0, 160)}`);
  }
  return parsed.data?.message_id ?? null;
}

type CandidateRow = MomentCardInput & {
  sourceRevision: string;
  confidentiality: string;
  artScene?: string | null;
  cardArtScenePrompt?: string | null;
  cardArtMimeType: string | null;
  cardArtImageData: Buffer | null;
  artMimeType: string | null;
  artImageData: Buffer | null;
};

export async function pushDailyMomentToFeishu(
  db: EgressDbLike,
  opts: MomentDailyPushOptions,
): Promise<MomentDailyPushResult> {
  const chatId = (opts.chatId ?? '').trim();
  const pushDay = opts.pushDay ?? momentPushClock(opts.now, opts.timeZone).day;
  const destination = opts.destinationLabel || (chatId ? `feishu:chat:${chatId}` : 'feishu:dry-run');

  if (!chatId && !opts.dryRun) {
    return {
      delivered: false,
      dryRun: false,
      pushDay,
      destination,
      momentId: null,
      messageId: null,
      skippedReason: 'no_destination',
    };
  }

  // 1. 当日幂等检查：自动日推若当日已有成功送达或 10 分钟内正在发送则直接跳过；手动加推允许同日再推新信笺
  if (!opts.dryRun && !opts.manual) {
    const existing = await db.query(
      `SELECT state, message_id FROM cl_moment_pushes
        WHERE workspace_id = $1::uuid AND destination = $2 AND push_day = $3::date AND manual IS FALSE
          AND (state = 'sent' OR (state = 'sending' AND updated_at > now() - interval '10 minutes'))
        LIMIT 1`,
      [opts.workspaceId, destination, pushDay],
    );
    if (existing.rows.length > 0) {
      return {
        delivered: false,
        dryRun: false,
        pushDay,
        destination,
        momentId: null,
        messageId: existing.rows[0]?.message_id ?? null,
        skippedReason: 'already_pushed_today',
      };
    }
  }

  // 2. 选取 1 张尚未推过该群、且引文文本也未重复推过的有效非机密信笺；
  // 新内容优先（近 7 天 > 近 30 天 > 存量旧笺），同梯队内轮换文体并按真实素材日期倒序；
  // public 来源只发本版本模型稿，internal 会议不排除（secret 仍严格拦截）。
  const effectiveSourceAt = `COALESCE(
    CASE WHEN (a.metadata->'archive'->>'documentDate') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
          AND ((a.metadata->'archive'->>'documentDate')::date::timestamp AT TIME ZONE 'UTC') <= now() + interval '1 day'
         THEN ((a.metadata->'archive'->>'documentDate')::date::timestamp AT TIME ZONE 'UTC') END,
    ${sourceAt}
  )`;
  const candidateRes = await db.query(
    `WITH last_pushed AS (
       SELECT m.kind
         FROM cl_moment_pushes p
         JOIN cl_moments m ON m.workspace_id = p.workspace_id AND m.id = p.moment_id
        WHERE p.workspace_id = $1::uuid AND p.destination = $2 AND p.state = 'sent'
        ORDER BY p.push_day DESC, p.created_at DESC
        LIMIT 1
     )
     SELECT c.id::text, c.kind, c.source_type AS "sourceType", c.source_id AS "sourceId",
            c.source_revision AS "sourceRevision", c.art_scene AS "artScene",
            a.title AS "sourceTitle", a.confidentiality,
            ${effectiveSourceAt} AS "sourceAt", c.title, c.quote, c.body, c.turn,
            cart.scene_prompt AS "cardArtScenePrompt",
            cart.mime_type AS "cardArtMimeType", cart.image_data AS "cardArtImageData",
            art.mime_type AS "artMimeType", art.image_data AS "artImageData"
       FROM cl_moments c
       JOIN assets a ON a.workspace_id = c.workspace_id AND a.id = c.source_id
       ${meetingJoin}
       LEFT JOIN cl_moment_card_art cart ON cart.workspace_id = c.workspace_id AND cart.moment_id = c.id AND cart.source_revision = c.source_revision
       LEFT JOIN cl_moment_art art ON art.workspace_id = c.workspace_id AND art.kind = c.kind
      WHERE c.workspace_id = $1::uuid
        AND c.kind IS NOT NULL
        AND a.confidentiality IN ('public', 'internal')
        -- public 来源只推本版本模型稿；internal 会议永不外发写作，允许直接进日推
        AND (
          (c.writing_state = 'written' AND c.writing_revision = c.source_revision)
          OR (m.id IS NOT NULL AND a.confidentiality = 'internal')
        )
        AND ${visible}
        AND c.source_type = ${sourceType}
        AND c.source_revision = ${revision}
        AND NOT EXISTS (
          SELECT 1 FROM cl_moment_pushes p
           WHERE p.workspace_id = c.workspace_id
             AND p.destination = $2
             AND p.state IN ('sending', 'sent')
             AND p.moment_id = c.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM cl_moment_pushes p2
            JOIN cl_moments m2 ON m2.workspace_id = p2.workspace_id AND m2.id = p2.moment_id
           WHERE p2.workspace_id = c.workspace_id
             AND p2.destination = $2
             AND p2.state IN ('sending', 'sent')
             AND m2.quote = c.quote
        )
      ORDER BY
        ($3::text IS NOT NULL AND c.kind = $3) DESC,
        COALESCE(${effectiveSourceAt} >= now() - interval '7 days', false) DESC,
        COALESCE(${effectiveSourceAt} >= now() - interval '30 days', false) DESC,
        (c.quote !~ '掌声欢迎|热烈掌声') DESC,
        (c.quote ~ '[。！？!?”」』）)]$' AND c.quote !~ '^[的了着过地得面⾯][的]?') DESC,
        (c.writing_state IS NOT DISTINCT FROM 'written') DESC,
        (c.kind IS DISTINCT FROM (SELECT kind FROM last_pushed)) DESC,
        (char_length(c.quote) BETWEEN 18 AND 78) DESC,
        ${effectiveSourceAt} DESC NULLS LAST,
        c.created_at DESC,
        c.id
      LIMIT 1`,
    [opts.workspaceId, destination, opts.preferredKind ?? null],
  );

  const candidate = candidateRes.rows[0] as CandidateRow | undefined;
  if (!candidate) {
    return {
      delivered: false,
      dryRun: Boolean(opts.dryRun),
      pushDay,
      destination,
      momentId: null,
      messageId: null,
      skippedReason: 'no_unpushed_moment',
    };
  }

  // 3. 统一外发门禁审计（secret 自动拦截）
  const previewCard = buildMomentFeishuCard(candidate, {
    workspaceName: opts.workspaceName,
    pushDay,
    appBaseUrl: opts.appBaseUrl,
  });
  const payloadSummary = createHash('sha256')
    .update(JSON.stringify([opts.workspaceId, destination, pushDay, candidate.id, candidate.quote, candidate.body]))
    .digest('hex');
  const gate = await evaluateEgressGate(db, {
    workspaceId: opts.workspaceId,
    channel: 'feishu',
    destination,
    items: [{ id: candidate.sourceId, confidentiality: candidate.confidentiality, label: candidate.sourceTitle }],
    payloadSummary,
    actorId: opts.actorId ?? 'system:moment-daily-push',
  });
  if (!gate.allowed) {
    return {
      delivered: false,
      dryRun: Boolean(opts.dryRun),
      pushDay,
      destination,
      momentId: candidate.id,
      messageId: null,
      skippedReason: 'egress_blocked',
      gate,
    };
  }

  if (opts.dryRun) {
    return {
      delivered: false,
      dryRun: true,
      pushDay,
      destination,
      momentId: candidate.id,
      messageId: null,
      gate,
      card: previewCard,
    };
  }

  // 4. 抢占当日账本租约（自动日推走唯一日期槽，手动加推直接插入新记录）
  const claim = opts.manual
    ? await db.query(
        `INSERT INTO cl_moment_pushes (workspace_id, moment_id, destination, push_day, manual, state)
         VALUES ($1::uuid, $2::uuid, $3, $4::date, true, 'sending')
         RETURNING id::text AS id`,
        [opts.workspaceId, candidate.id, destination, pushDay],
      )
    : await db.query(
        `INSERT INTO cl_moment_pushes (workspace_id, moment_id, destination, push_day, manual, state)
         VALUES ($1::uuid, $2::uuid, $3, $4::date, false, 'sending')
         ON CONFLICT (workspace_id, destination, push_day) WHERE manual IS FALSE DO UPDATE
           SET moment_id = EXCLUDED.moment_id, state = 'sending', error_code = NULL, updated_at = now()
         WHERE cl_moment_pushes.state = 'failed'
            OR (cl_moment_pushes.state = 'sending' AND cl_moment_pushes.updated_at <= now() - interval '10 minutes')
         RETURNING id::text AS id`,
        [opts.workspaceId, candidate.id, destination, pushDay],
      );
  const pushId = claim.rows[0]?.id ? String(claim.rows[0].id) : null;
  if (!pushId) {
    return {
      delivered: false,
      dryRun: false,
      pushDay,
      destination,
      momentId: candidate.id,
      messageId: null,
      skippedReason: 'already_pushed_today',
      gate,
    };
  }

  // 5. 走本地飞书应用「知识库助手」（FEISHU_APP_ID + FEISHU_APP_SECRET）发送；未配凭证时回退本地 lark-cli
  const cfg = readMomentDailyPushConfig();
  const appId = (opts.appId ?? cfg.appId).trim();
  const appSecret = (opts.appSecret ?? cfg.appSecret).trim();
  const appBaseUrl = opts.appBaseUrl !== undefined ? opts.appBaseUrl : cfg.appBaseUrl;
  const doFetch = opts.fetchFn ?? globalThis.fetch;

  let card = previewCard;
  let messageId: string | null = null;
  try {
    if (appId && appSecret) {
      const token = await fetchTenantToken(doFetch, appId, appSecret);
      if (opts.includeArt !== false) {
        let artMime = candidate.cardArtMimeType;
        let artBytes = candidate.cardArtImageData;
        const customSceneTrim = candidate.artScene?.trim().replace(/[。！？]+$/u, '') || null;
        const needsCustomArtUpgrade = Boolean(
          customSceneTrim && (!candidate.cardArtScenePrompt || !candidate.cardArtScenePrompt.includes(customSceneTrim)),
        );
        if ((!artBytes || needsCustomArtUpgrade) && candidate.sourceRevision) {
          const generated = await ensureMomentCardArt(db, {
            workspaceId: opts.workspaceId,
            momentId: candidate.id,
            sourceRevision: candidate.sourceRevision,
            kind: candidate.kind,
            title: candidate.title,
            quote: candidate.quote,
            body: candidate.body,
            customScene: candidate.artScene,
            actorId: opts.actorId ?? 'system:moment-daily-push',
            // 单测若传入自定义 fetchFn 而未显式传 artRenderer，默认不发真实外网 Bella 请求，回退已有分类画
            renderer: opts.artRenderer !== undefined ? opts.artRenderer : opts.fetchFn ? null : undefined,
          }).catch(() => null);
          if (generated) {
            artMime = generated.mimeType;
            artBytes = generated.imageData;
          }
        }
        if (!artBytes && candidate.artImageData && candidate.artMimeType) {
          artMime = candidate.artMimeType;
          artBytes = candidate.artImageData;
        }
        if (artBytes && artMime) {
          const imageKey = await tryUploadArtImage(doFetch, token, artMime, artBytes);
          if (imageKey) {
            card = buildMomentFeishuCard(candidate, {
              workspaceName: opts.workspaceName,
              pushDay,
              appBaseUrl,
              imageKey,
            });
          }
        }
      }
      messageId = await sendInteractiveCardViaApp(doFetch, token, chatId, pushId, card);
    } else {
      messageId = await sendInteractiveCardViaLarkCli(
        opts.larkCliBin || cfg.larkCliBin,
        chatId,
        `moment-${pushDay}-${opts.workspaceId.slice(0, 8)}`,
        card,
      );
    }
  } catch (err) {
    await db
      .query(
        `UPDATE cl_moment_pushes
            SET state = 'failed', error_code = $3, updated_at = now()
          WHERE workspace_id = $1::uuid AND id = $2::uuid`,
        [opts.workspaceId, pushId, 'FEISHU_SEND_FAILED'],
      )
      .catch(() => {});
    throw err;
  }

  await db.query(
    `UPDATE cl_moment_pushes
        SET state = 'sent', message_id = $3, error_code = NULL, updated_at = now()
      WHERE workspace_id = $1::uuid AND id = $2::uuid`,
    [opts.workspaceId, pushId, messageId],
  );

  if (opts.publishToOutbox !== false) {
    const outboxDb: OutboxQueryClient = { query: (sql, params) => db.query(sql, params) };
    await publishOutboxEvent(outboxDb, {
      workspaceId: opts.workspaceId,
      type: MOMENT_DAILY_PUSHED_EVENT,
      payload: {
        destination,
        pushDay,
        momentId: candidate.id,
        kind: candidate.kind,
        messageId,
      },
    }).catch(() => {});
  }

  return {
    delivered: true,
    dryRun: false,
    pushDay,
    destination,
    momentId: candidate.id,
    messageId,
    gate,
    card,
  };
}
