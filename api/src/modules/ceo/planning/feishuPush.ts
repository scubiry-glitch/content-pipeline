// api/src/modules/ceo/planning/feishuPush.ts
// 飞书每日焦点推送 & Markdown 导出（统一经由 kernel/egress 门禁 + OutboxEventBus，ADR-006 P3.2 / P3.3）

import type { DatabaseAdapter } from '../types.js';
import {
  enforceEgressGate,
  type EgressCheckResult,
  type EgressItem,
  type OutboxEventBus,
} from '../../../kernel/index.js';
import type { PlanningBundle } from './types.js';

export const CEO_DAILY_PUSHED_EVENT = 'ceo.planning.daily_pushed';

export interface FeishuPushOptions {
  workspaceId: string;
  bundle: PlanningBundle;
  webhookUrl?: string | null;
  destinationLabel?: string | null;
  actorId?: string | null;
  humanConfirmed?: boolean;
  confirmedBy?: string | null;
  confirmationReason?: string | null;
  dryRun?: boolean;
  appBaseUrl?: string | null;
  fetchFn?: typeof fetch;
  outboxBus?: OutboxEventBus | null;
}

export interface FeishuPushResult {
  gate: EgressCheckResult;
  dryRun: boolean;
  delivered: boolean;
  httpStatus: number | null;
  card: Record<string, unknown>;
}

export function collectBundleEgressItems(bundle: PlanningBundle): EgressItem[] {
  const map = new Map<string, EgressItem>();
  for (const f of bundle.dailyFocus) {
    if (f.dependencies.length === 0) {
      map.set(f.id, { id: f.id, confidentiality: f.confidentiality, label: f.title });
    } else {
      for (const dep of f.dependencies) {
        map.set(dep.id, { id: dep.id, confidentiality: dep.confidentiality, label: dep.label });
      }
    }
  }
  for (const d of bundle.weeklyReview.decisionChanges) {
    map.set(d.id, { id: d.id, confidentiality: d.confidentiality, label: d.title });
  }
  for (const a of bundle.weeklyReview.falsifiedAssumptions) {
    map.set(a.id, { id: a.id, confidentiality: a.confidentiality, label: a.text });
  }
  return [...map.values()];
}

export function buildFeishuDailyFocusCard(
  bundle: PlanningBundle,
  opts: { appBaseUrl?: string | null; timezoneLabel?: string } = {},
): Record<string, unknown> {
  const tz = opts.timezoneLabel ?? 'Australia/Sydney';
  const dateLabel = bundle.generatedAt.slice(0, 10);
  const focusLines =
    bundle.dailyFocus.length > 0
      ? bundle.dailyFocus.map(
          (f) =>
            `**${f.rank}. [${f.priority}] ${f.title}**${f.basisChanged ? ' ⚠️ _依据已变化_' : ''}\n` +
            `  - ${f.rationale}\n` +
            `  - 建议动作：${f.actionHint}`,
        )
      : ['今日账本无高优阻塞项，可按既定节奏推进。'];

  const sc = bundle.weeklyReview.commitmentScorecard;
  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: `**${bundle.weeklyReview.headline}**`,
      },
    },
    { tag: 'hr' },
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: focusLines.join('\n\n'),
      },
    },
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
  ];

  if (opts.appBaseUrl) {
    const clean = opts.appBaseUrl.replace(/\/$/, '');
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '打开规划台下钻依据 →' },
          type: 'primary',
          url: `${clean}/ceo/internal/ceo/planning`,
        },
      ],
    });
  }

  return {
    msg_type: 'interactive',
    card: {
      header: {
        title: { tag: 'plain_text', content: `每日焦点 · ${dateLabel}` },
        template: bundle.dailyFocus.some((f) => f.priority === 'P0') ? 'orange' : 'wathet',
      },
      elements,
    },
  };
}

export async function pushDailyFocusToFeishu(
  db: DatabaseAdapter,
  opts: FeishuPushOptions,
): Promise<FeishuPushResult> {
  const card = buildFeishuDailyFocusCard(opts.bundle, { appBaseUrl: opts.appBaseUrl });
  const items = collectBundleEgressItems(opts.bundle);
  const webhookUrl = (opts.webhookUrl ?? process.env.CEO_FEISHU_DAILY_WEBHOOK_URL ?? '').trim();
  const destination = opts.destinationLabel || (webhookUrl ? 'feishu-webhook' : 'feishu-dry-run');

  const { gate, result } = await enforceEgressGate(
    db,
    {
      workspaceId: opts.workspaceId,
      channel: 'feishu',
      destination,
      items,
      payloadSummary: `${opts.bundle.generatedAt}|${opts.bundle.memberHash}`,
      actorId: opts.actorId ?? null,
      humanConfirmed: opts.humanConfirmed,
      confirmedBy: opts.confirmedBy ?? null,
      confirmationReason: opts.confirmationReason ?? null,
    },
    async () => {
      if (opts.dryRun || !webhookUrl) {
        return { delivered: false, httpStatus: null };
      }
      const doFetch = opts.fetchFn ?? globalThis.fetch;
      const resp = await doFetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(card),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`Feishu webhook HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      if (opts.outboxBus) {
        await opts.outboxBus
          .publish(db, {
            workspaceId: opts.workspaceId,
            eventType: CEO_DAILY_PUSHED_EVENT,
            payload: {
              destination,
              memberHash: opts.bundle.memberHash,
              focusCount: opts.bundle.dailyFocus.length,
              highestConfidentiality: opts.bundle.highestConfidentiality,
            },
          })
          .catch(() => { /* best effort */ });
      }
      return { delivered: true, httpStatus: resp.status };
    },
  );

  return {
    gate,
    dryRun: Boolean(opts.dryRun || !webhookUrl),
    delivered: result.delivered,
    httpStatus: result.httpStatus,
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
