import { describe, it, expect, vi, afterEach } from 'vitest';
import { isPlaceholderOwnerName } from '../../../src/modules/ceo/planning/signals.js';
import { warRoomFormationPrompt } from '../../../src/modules/ceo/prompts/war-room-formation.js';
import { parseSkeleton } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import { getRoomsPulse } from '../../../src/modules/ceo/rooms/pulse.js';
import {
  buildFeishuDailyFocusCard,
  buildFeishuWeeklyBalconyCard,
  pickHardestRoomChallenge,
} from '../../../src/modules/ceo/planning/feishuPush.js';
import { generatePlanningFromLedger } from '../../../src/modules/ceo/planning/generator.js';
import { CeoScheduler } from '../../../src/modules/ceo/pipelines/scheduler.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('WHY 对齐收口 · 身份边界 / 抽取质量 / 反向闭环 / 主动节律', () => {
  it('1. 占位责任人过滤统一覆盖 机主 / 全团队 / 双方 / 说话人N', () => {
    expect(isPlaceholderOwnerName('机主')).toBe(true);
    expect(isPlaceholderOwnerName('全团队')).toBe(true);
    expect(isPlaceholderOwnerName('双方')).toBe(true);
    expect(isPlaceholderOwnerName('说话人2')).toBe(true);
    expect(isPlaceholderOwnerName('Speaker 1')).toBe(true);
    expect(isPlaceholderOwnerName('张磊')).toBe(false);
    expect(isPlaceholderOwnerName('周明')).toBe(false);
  });

  it('2. War Room 阵型提示词注入真实团队成员，过滤占位词并明禁外脑名人', () => {
    const sys = warRoomFormationPrompt.systemPrompt();
    expect(sys).toContain('Andrej Karpathy');
    expect(sys).toContain('左晖');
    expect(sys).toContain('机主');

    const user = warRoomFormationPrompt.userPrompt({
      scopeId: null,
      scopeName: '(综合)',
      meetings: [],
      judgments: [],
      commitments: [
        { text: '推进交付', ownerName: '机主', state: 'in_progress', dueAt: null },
        { text: '完成合规审核', ownerName: '陈默', state: 'in_progress', dueAt: '2026-12-10' },
      ],
      directors: [],
      briefs: [],
      extra: {
        ceoName: '李总',
        teamMembers: [
          { name: '林远', role: '业务负责人', count: 5 },
          { name: '全团队', role: '未知', count: 3 },
        ],
      },
    } as any);

    expect(user).toContain('CEO 姓名: 李总');
    expect(user).toContain('林远');
    expect(user).toContain('陈默');
    expect(user).not.toContain('- 机主');
    expect(user).not.toContain('- 全团队');

    // Schema 容错：兼容模型把 severity 拆成相邻对象或输出 high/medium/low
    const parsed = warRoomFormationPrompt.outputSchema.parse({
      nodes: [
        { id: 'n1', label: '李总', role: 'CEO', weight: 1 },
        { id: 'n2', label: '林远', role: '业务负责人', weight: 0.8 },
      ],
      links: [{ source: 'n1', target: 'n2', kind: 'conflicts', temp: 0.6 }],
      conflict_kinds: { 推进节奏分歧: 2 },
      gaps: [
        { text: '近 4 周 60% 承诺无明确截止日', action: '下次周会强制补齐截止日' },
        { severity: 'high' },
      ],
      conflict_temp: 0.6,
    });
    expect(parsed.gaps).toHaveLength(1);
    expect(parsed.gaps[0].severity).toBe('critical');
  });

  it('3. Stage1 parseSkeleton 保留中文相对日期供 Stage15 解析，并清洗 无/待定', () => {
    const raw = JSON.stringify({
      commitments: [
        { localId: 'C1', text: '提交新版定价方案', owner: '林远', due: '下周五前', anchorTurns: [1] },
        { localId: 'C2', text: '对齐监管口径', owner: '陈默', due: '2026-12-15T00:00:00Z', anchorTurns: [2] },
        { localId: 'C3', text: '跟进客户反馈', owner: '周明', due: '待定', anchorTurns: [3] },
      ],
    });
    const parsed = parseSkeleton(raw, { people: {}, entities: {} });
    expect(parsed.ok).toBe(true);
    expect(parsed.skeleton.commitments).toHaveLength(3);
    expect(parsed.skeleton.commitments[0].due).toBe('下周五前');
    expect(parsed.skeleton.commitments[1].due).toBe('2026-12-15');
    expect(parsed.skeleton.commitments[2].due).toBeNull();
  });

  it('4. getRoomsPulse 返回近 14 天 doneSourceKeys，且 pickHardestRoomChallenge 跳过已收口房间', async () => {
    const mockDb = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM ceo_prisms')) {
          return { rows: [{ alignment: 0.7, board_score: 0.6, coord: 0.5, team: 0.4, ext: 0.8, self: 0.75, computed_at: '2026-12-08T00:00:00Z' }] };
        }
        if (sql.includes('FROM ceo_tower_delay_shapes')) {
          return {
            rows: [{
              id: 'row-tower-1',
              generated_at: '2026-12-08T01:00:00Z',
              payload: {
                headline: '7 条关键承诺已逾期且停滞',
                findings: [{ severity: 'high' }, { severity: 'high' }],
                questions: [{ q: '这 7 条逾期承诺里，哪两条该本周直接砍掉？' }],
              },
            }],
          };
        }
        if (sql.includes('FROM ceo_say_do_audits')) {
          return {
            rows: [{
              id: 'row-compass-1',
              generated_at: '2026-12-08T01:00:00Z',
              payload: {
                headline: '主线 A 只分到 18% 会议时间',
                findings: [{ severity: 'high' }],
                questions: [{ q: '下周哪两个非主线例会可以直接取消？' }],
              },
            }],
          };
        }
        if (sql.includes('FROM ceo_planning_items')) {
          return {
            rows: [
              { source_key: 'room.tower:row-tower-1', state: 'done', wk: '2026-12-07' },
              { source_key: 'room.compass:row-compass-1', state: 'active', wk: '2026-12-07' },
            ],
          };
        }
        return { rows: [] };
      }),
    };

    const pulse = await getRoomsPulse(mockDb as any, '61307c1b-f493-45d2-803d-1250ad26c14c', {
      now: new Date('2026-12-08T02:00:00Z'),
    });
    expect(pulse.doneSourceKeys).toEqual(['room.tower:row-tower-1']);
    expect(pulse.savedSourceKeys).toContain('room.compass:row-compass-1');

    // tower 尽管有 2 个 highSeverity，但已在规划台 done 收口，应自动选出未收口的 compass！
    const hardest = pickHardestRoomChallenge(pulse);
    expect(hardest?.room).toBe('compass');
    expect(hardest?.roomLabel).toBe('罗盘');
    expect(hardest?.topQuestion).toContain('哪两个非主线例会');
  });

  it('5. 晨间飞书卡附带六室最刺眼追问 + 周末阳台反思提醒卡格式正确', () => {
    const bundle = {
      ...generatePlanningFromLedger({
        nowIso: '2026-12-08T02:00:00.000Z',
        commitments: [],
        decisions: [],
        assumptions: [],
        attention: [],
      }),
      cached: false,
      dirty: false,
    };

    const dailyCard = buildFeishuDailyFocusCard(bundle, {
      appBaseUrl: 'https://ceo.example.com',
      hardestRoomChallenge: {
        room: 'compass',
        roomLabel: '罗盘',
        featureName: '言行对账',
        headline: '主线 A 只分到 18% 会议时间',
        topQuestion: '下周哪两个例会可以直接取消？',
      },
    });
    const dailyJson = JSON.stringify(dailyCard);
    expect(dailyJson).toContain('六室最刺眼追问');
    expect(dailyJson).toContain('罗盘（言行对账）');
    expect(dailyJson).toContain('下周哪两个例会可以直接取消？');

    const balconyCard = buildFeishuWeeklyBalconyCard({
      weekStart: '2026-12-07',
      headline: '本周你在关键决策会上连续 3 次推迟表态',
      questions: [
        { q: '你推迟表态是在等数据，还是在回避一次人事冲突？', why: '近两周 3 次高风险议题未给出截止日' },
      ],
      appBaseUrl: 'https://ceo.example.com',
    });
    const balconyJson = JSON.stringify(balconyCard);
    expect(balconyJson).toContain('周末阳台 · 三个问题（2026-12-07）');
    expect(balconyJson).toContain('回避一次人事冲突');
    expect(balconyJson).toContain('https://ceo.example.com/ceo/internal/ceo/balcony');
  });

  it('6. CeoScheduler.maybeWorkdayPushTick 仅在工作日 08:30 档触发且同日幂等，周末跳过', async () => {
    const pushMock = vi.fn(async () => ({ pushed: 1, skipped: 0 }));
    const scheduler = new CeoScheduler(
      { db: { query: async () => ({ rows: [] }) } } as any,
      { runDailyPush: pushMock },
    );

    // 2026-12-06 是周日 → 跳过
    await scheduler.maybeWorkdayPushTick(new Date(2026, 11, 6, 8, 35));
    expect(pushMock).not.toHaveBeenCalled();

    // 2026-12-07 是周一 08:20 → 早于 08:30 跳过
    await scheduler.maybeWorkdayPushTick(new Date(2026, 11, 7, 8, 20));
    expect(pushMock).not.toHaveBeenCalled();

    // 2026-12-07 周一 08:30 → 触发一次；08:45 同日不重复
    await scheduler.maybeWorkdayPushTick(new Date(2026, 11, 7, 8, 30));
    await scheduler.maybeWorkdayPushTick(new Date(2026, 11, 7, 8, 45));
    expect(pushMock).toHaveBeenCalledTimes(1);

    // 2026-12-08 周二 08:31 → 再次触发
    await scheduler.maybeWorkdayPushTick(new Date(2026, 11, 8, 8, 31));
    expect(pushMock).toHaveBeenCalledTimes(2);
  });

  it('7. CeoScheduler.maybeKbDigestTick 工作日 13:00 档推送知识日报（与 08:30 焦点卡错峰），同日幂等且周末跳过', async () => {
    const kbMock = vi.fn(async () => ({ pushed: 1, skipped: 0 }));
    const scheduler = new CeoScheduler(
      { db: { query: async () => ({ rows: [] }) } } as any,
      { runKbDigestPush: kbMock },
    );

    // 2026-12-06 是周日 13:05 → 跳过
    await scheduler.maybeKbDigestTick(new Date(2026, 11, 6, 13, 5));
    expect(kbMock).not.toHaveBeenCalled();

    // 2026-12-07 是周一 12:50 → 未到档；08:30 的焦点档也不触发 KB
    await scheduler.maybeKbDigestTick(new Date(2026, 11, 7, 12, 50));
    await scheduler.maybeKbDigestTick(new Date(2026, 11, 7, 8, 30));
    expect(kbMock).not.toHaveBeenCalled();

    // 2026-12-07 周一 13:00 → 触发一次；13:10 同日不重复
    await scheduler.maybeKbDigestTick(new Date(2026, 11, 7, 13, 0));
    await scheduler.maybeKbDigestTick(new Date(2026, 11, 7, 13, 10));
    expect(kbMock).toHaveBeenCalledTimes(1);

    // 2026-12-08 周二 13:05 → 再次触发
    await scheduler.maybeKbDigestTick(new Date(2026, 11, 8, 13, 5));
    expect(kbMock).toHaveBeenCalledTimes(2);
  });

  it('8. KB_DAILY_PUSH_AUTO=0 可单独关闭知识日报档（不影响 08:30 焦点档）', async () => {
    const kbMock = vi.fn(async () => ({ pushed: 1, skipped: 0 }));
    const focusMock = vi.fn(async () => ({ pushed: 1, skipped: 0 }));
    const prev = process.env.KB_DAILY_PUSH_AUTO;
    process.env.KB_DAILY_PUSH_AUTO = '0';
    try {
      const scheduler = new CeoScheduler(
        { db: { query: async () => ({ rows: [] }) } } as any,
        { runKbDigestPush: kbMock, runDailyPush: focusMock },
      );
      await scheduler.maybeKbDigestTick(new Date(2026, 11, 7, 13, 0));
      expect(kbMock).not.toHaveBeenCalled();
      // 焦点档照常（runDailyPush hook 存在即启用）
      await scheduler.maybeWorkdayPushTick(new Date(2026, 11, 7, 8, 30));
      expect(focusMock).toHaveBeenCalledTimes(1);
    } finally {
      if (prev === undefined) delete process.env.KB_DAILY_PUSH_AUTO;
      else process.env.KB_DAILY_PUSH_AUTO = prev;
    }
  });
});
