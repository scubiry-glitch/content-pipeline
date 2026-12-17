// A5.3 每日焦点方法（逐个生成再汇总、规则兜底、置信度、版本化格式）与推送设置优先级单测
import { describe, it, expect, vi } from 'vitest';
import {
  DAILY_FOCUS_SCHEMA_VERSION,
  synthesizeDailyFocusReport,
} from '../../../src/modules/ceo/planning/dailyFocusSynthesis.js';
import {
  maskWebhookUrl,
  resolvePushDestination,
  readWorkspacePushSettings,
  saveWorkspacePushSettings,
} from '../../../src/modules/ceo/planning/pushSettings.js';
import type { PlanningBundle } from '../../../src/modules/ceo/planning/types.js';

function sampleBundle(): PlanningBundle {
  return {
    axis: 'planning-daily-weekly',
    generatedAt: '2026-12-08T02:00:00Z',
    cached: false,
    memberHash: 'hash-abc123',
    dirty: false,
    basisChanged: false,
    basisChangedIds: [],
    highestConfidentiality: 'internal',
    agenda: [],
    dailyFocus: [
      {
        id: 'f1',
        rank: 1,
        sourceKey: 'mn.commitment:1',
        basisVersion: 'v1',
        evidenceDay: '2026-12-07',
        priority: 'P0',
        category: 'overdue_commitment',
        title: '完成江苏银行协议签署',
        rationale: '已逾期 10 天 · 负责人赵一濛',
        actionHint: '今天 18:00 前确认签署时间',
        confidentiality: 'internal',
        dependsOnIds: ['1'],
        dependencies: [],
        basisChanged: false,
        basisNotice: null,
      },
      {
        id: 'f2',
        rank: 2,
        sourceKey: 'mn.decision:2',
        basisVersion: 'v2',
        evidenceDay: '2026-12-06',
        priority: 'P1',
        category: 'decision_review',
        title: '复核贵阳旅居房源录入排期',
        rationale: '关联前提已变化',
        actionHint: '召开 15 分钟对齐会',
        confidentiality: 'public',
        dependsOnIds: ['2'],
        dependencies: [],
        basisChanged: true,
        basisNotice: '前置依据已变化',
      },
    ],
    weeklyReview: {
      weekStart: '2026-12-07',
      weekEnd: '2026-12-13',
      headline: '本周涉及 10 项承诺，2 项已兑现。',
      commitmentScorecard: { total: 10, done: 2, onTrack: 5, atRisk: 1, slipped: 2, cancelled: 0 },
      decisionChanges: [],
      falsifiedAssumptions: [],
      attentionSummary: [],
      nextWeekFocus: [],
      egressItems: [],
      markdown: '# review',
      confidentiality: 'internal',
      dependsOnIds: [],
      basisChanged: false,
      basisNotice: null,
    },
    dependsOnIds: ['1', '2'],
    meta: { source: 'staged', freshness: '2026-12-08T00:00:00Z', display_state: 'ok', proposed_relation_count: 0 },
  };
}

describe('A5.3 每日焦点：逐个生成再汇总 + 模型失败规则兜底标低置信度', () => {
  it('逐个调用单条生成器再调用汇总器，输出版本化格式 ceo.daily_focus.v2', async () => {
    const itemSynth = vi.fn(async (item) => ({
      brief: `[LLM] ${item.title}`,
      nextStep: `[LLM 动作] ${item.actionHint}`,
      confidence: 'high' as const,
    }));
    const rollupSynth = vi.fn(async (items) => ({
      headline: `[LLM 汇总] 今日共 ${items.length} 条焦点`,
      topActions: items.map((i) => i.nextStep),
    }));

    const report = await synthesizeDailyFocusReport(sampleBundle(), {
      itemSynthesizer: itemSynth,
      rollupSynthesizer: rollupSynth,
    });

    expect(report.schemaVersion).toBe(DAILY_FOCUS_SCHEMA_VERSION);
    expect(report.version).toBe(2);
    expect(itemSynth).toHaveBeenCalledTimes(2);
    expect(rollupSynth).toHaveBeenCalledTimes(1);
    expect(report.items.every((i) => i.method === 'llm' && i.confidence === 'high')).toBe(true);
    expect(report.overallConfidence).toBe('high');
    expect(report.fallbackCount).toBe(0);
    expect(report.headline).toContain('今日共 2 条焦点');
  });

  it('单条模型失败时该条回退规则兜底并标低置信度，整体降级为 medium', async () => {
    const itemSynth = vi.fn(async (item) => {
      if (item.id === 'f1') throw new Error('LLM timeout');
      return { brief: '正常总结', nextStep: '正常动作', confidence: 'high' as const };
    });

    const report = await synthesizeDailyFocusReport(sampleBundle(), { itemSynthesizer: itemSynth });
    expect(report.items[0].method).toBe('rule_fallback');
    expect(report.items[0].confidence).toBe('low');
    expect(report.items[0].fallbackReason).toContain('LLM timeout');
    expect(report.items[0].brief).toContain('完成江苏银行协议签署');

    expect(report.items[1].method).toBe('llm');
    expect(report.items[1].confidence).toBe('high');
    expect(report.fallbackCount).toBe(1);
    expect(report.overallConfidence).toBe('medium');
  });

  it('全部模型失败时全部走规则兜底并标记整体低置信度 low', async () => {
    const report = await synthesizeDailyFocusReport(sampleBundle(), {
      itemSynthesizer: async () => { throw new Error('upstream 503'); },
      rollupSynthesizer: async () => { throw new Error('upstream 503'); },
    });

    expect(report.fallbackCount).toBe(2);
    expect(report.items.every((i) => i.method === 'rule_fallback' && i.confidence === 'low')).toBe(true);
    expect(report.overallConfidence).toBe('low');
    expect(report.rollupMethod).toBe('rule_fallback');
    expect(report.headline).toContain('完成江苏银行协议签署');
  });
});

describe('A5.3 推送设置：Webhook 来源优先级与脱敏读写', () => {
  it('按 request_override > workspace_setting > env_default > none 解析目标', () => {
    const ws = { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/ws-secret-1234', chatId: null, enabled: true };
    const env = { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/env-secret-9999', chatId: 'oc_env' };

    expect(resolvePushDestination({ webhookUrl: 'https://hook.req/abc12345' }, ws, env)).toMatchObject({
      source: 'request_override',
      webhookUrl: 'https://hook.req/abc12345',
    });
    expect(resolvePushDestination({}, ws, env)).toMatchObject({
      source: 'workspace_setting',
      webhookUrl: ws.webhookUrl,
    });
    expect(resolvePushDestination({}, { webhookUrl: null, chatId: null, enabled: true }, env)).toMatchObject({
      source: 'env_default',
      webhookUrl: env.webhookUrl,
    });
    expect(resolvePushDestination({}, { webhookUrl: null, chatId: null, enabled: false }, {})).toMatchObject({
      source: 'none',
      webhookUrl: null,
    });
  });

  it('maskWebhookUrl 隐藏完整路径密文，工作区设置可安全读写', async () => {
    expect(maskWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456')).toBe(
      'https://open.feishu.cn/...3456',
    );
    expect(maskWebhookUrl(null)).toBeNull();

    let savedSettings: any = {};
    const db: any = {
      async query(sql: string, params: any[]) {
        if (/^SELECT settings FROM workspaces/i.test(sql.trim())) {
          return { rows: [{ settings: savedSettings }] };
        }
        if (/^UPDATE workspaces\s+SET settings/i.test(sql.trim())) {
          savedSettings = { ...savedSettings, ceoDailyPush: JSON.parse(params[1]) };
          return { rows: [{ settings: savedSettings }] };
        }
        return { rows: [] };
      },
    };
    const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
    await saveWorkspacePushSettings(db, WS, {
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/tok9988',
      chatId: 'oc_123',
      enabled: true,
    });
    const read = await readWorkspacePushSettings(db, WS);
    expect(read.webhookUrl).toBe('https://open.feishu.cn/open-apis/bot/v2/hook/tok9988');
    expect(read.chatId).toBe('oc_123');
    expect(read.enabled).toBe(true);
  });
});

it('每日焦点在汇总后保留去重的原会与承诺 ID', async () => {
  const bundle = sampleBundle();
  const ref = { type: 'mn.commitment' as const, id: 'c', meetingId: 'm' };
  bundle.dailyFocus[0].dependencies = Array(2).fill({ ...ref, label: '交付', personId: null, confidentiality: 'internal' });
  const report = await synthesizeDailyFocusReport(bundle, {
    rollupSynthesizer: async (items) => {
      expect(items[0]).not.toHaveProperty('references');
      return { headline: '今日' };
    },
  });
  expect(report.items[0].references).toEqual([ref]);
});
