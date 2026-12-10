/**
 * G-B10：董事会厅 hero 规则层重写（P3）。
 *
 * 现状是「12 条结论里一半不可核验」：
 *   - 决策改口不设时间窗，只按 LIMIT 12 取，多少年前的改口都算 high；
 *   - 逾期敞口把 at_risk 也算进去，文案却写「高优逾期」；
 *   - 反复关切与覆盖漂移的 evidence 恒为 []，照样能报 high；
 *   - 覆盖漂移用关切主题前 3 字做子串匹配，系统性误报；
 *   - 规划台近 14 天已办结的事，规则层不参考，同一问题反复以「新」出现。
 * 处置见下方各用例。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildConsistencyAudit,
  consistencyMemberHash,
  type ConsistencyFacts,
} from '../../../src/modules/ceo/rooms/boardroom/consistency.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(join(REPO, p), 'utf8');
/** SQL 断言只看可执行语句，注释里提到 at_risk 不算数 */
const stripComments = (src: string) => src.replace(/--[^\n]*/g, '');

const base: ConsistencyFacts = {
  latestBrief: { id: 'b2', boardSession: '2026 Q4', version: 2, date: '2026-12-07', tocTitles: ['增长概览'] },
  previousBrief: null,
  supersededDecisions: [
    {
      id: 'd1',
      title: '账务体系走银行账户不再用理房通',
      date: '2026-09-03',
      meetingId: 'm1',
      meetingTitle: '账务讨论',
      isCurrent: false,
      needsReview: false,
      supersededByTitle: '恢复理房通对接',
    },
  ],
  recentDecisions: [],
  repeatedConcerns: [
    {
      id: 'c1',
      directorName: '林雾',
      role: 'LP',
      topic: '美租定价模型反复调整',
      raisedCount: 5,
      raisedAt: '2026-11-20',
      sourceMeetingId: 'm9',
      sourceMeetingTitle: '董事会 Q3',
      sourceMeetingDate: '2026-11-20',
    },
  ],
  lateCommitments: [
    {
      id: 'l1',
      text: '交付压力测试报告',
      ownerName: '赵一濛',
      overdueDays: 42,
      meetingId: 'm3',
      meetingTitle: '风控会',
      meetingDate: '2026-10-10',
    },
  ],
};

const kinds = (f: ConsistencyFacts) => buildConsistencyAudit(f).findings.map((x) => x.kind);

describe('G-B10-1 · high 必须有证据', () => {
  it('无 evidence 的 high 自动降为 medium', () => {
    const audit = buildConsistencyAudit({
      ...base,
      // 反复关切没有来源会议 → 原本是 high
      repeatedConcerns: [{ ...base.repeatedConcerns[0], sourceMeetingId: null }],
    });
    const f = audit.findings.find((x) => x.kind === 'repeated_unanswered_concerns');
    expect(f).toBeTruthy();
    expect(f!.evidence).toEqual([]);
    expect(f!.severity).toBe('medium');
  });

  it('有 evidence 的仍然可以 high', () => {
    const audit = buildConsistencyAudit(base);
    const f = audit.findings.find((x) => x.kind === 'repeated_unanswered_concerns');
    expect(f!.evidence.length).toBeGreaterThan(0);
    expect(f!.severity).toBe('high');
  });
});

describe('G-B10-2 · 决策改口加 90 天时间窗', () => {
  it('没有沿用旧口径时只算 medium', () => {
    const audit = buildConsistencyAudit(base);
    const f = audit.findings.find((x) => x.kind === 'decision_reversal');
    expect(f!.severity).toBe('medium');
  });

  it('最新简报仍沿用被推翻的口径时才是 high', () => {
    const audit = buildConsistencyAudit({
      ...base,
      latestBrief: { ...base.latestBrief!, tocTitles: ['增长概览', '账务体系走银行账户不再用理房通'] },
    });
    const f = audit.findings.find((x) => x.kind === 'decision_reversal');
    expect(f!.severity).toBe('high');
  });

  it('查询带 90 天窗口', () => {
    const src = stripComments(read('api/src/modules/ceo/rooms/boardroom/consistencyRun.ts'));
    const at = src.indexOf('v_decision_lineage d');
    const sql = src.slice(at, src.indexOf('LIMIT 12', at));
    expect(sql).toMatch(/INTERVAL '90 days'/);
  });
});

describe('G-B10-3 · 逾期敞口只认真正逾期的', () => {
  it('SQL 不再把 at_risk 计入逾期', () => {
    const src = stripComments(read('api/src/modules/ceo/rooms/boardroom/consistencyRun.ts'));
    const at = src.indexOf('FROM v_commitment_ledger c');
    const sql = src.slice(at, src.indexOf('LIMIT 10', at));
    expect(sql).not.toMatch(/at_risk/);
    expect(sql).toMatch(/status = 'late'/);
  });

  it('文案不再写「高优逾期」', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/consistency.ts');
    expect(src).toMatch(/已逾期/);
    expect(src).not.toMatch(/高优逾期/);
  });
});

describe('G-B10-4 · 反复追问的证据指向来源会议', () => {
  it('evidence 带 source_meeting 的会议', () => {
    const audit = buildConsistencyAudit(base);
    const f = audit.findings.find((x) => x.kind === 'repeated_unanswered_concerns')!;
    expect(f.evidence[0]).toMatchObject({ meetingId: 'm9', title: '董事会 Q3', date: '2026-11-20' });
  });

  it('SQL 取 source_meeting_id 并 join 会议', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/consistencyRun.ts');
    expect(src).toMatch(/c\.source_meeting_id/);
    expect(src).toMatch(/source_meeting_title/);
  });
});

describe('G-B10-5 · 覆盖漂移先下线', () => {
  it('不再产出 brief_coverage_drift', () => {
    // 简报只有「增长概览」，关切是美租定价 —— 老规则必然报漂移
    expect(kinds(base)).not.toContain('brief_coverage_drift');
  });

  it('代码里没有前 3 字子串匹配的判定', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/consistency.ts');
    expect(src).not.toMatch(/keywords\.slice\(0, 3\)/);
  });
});

describe('G-B10-6 · 规划台近 14 天已办结的不再当悬案', () => {
  it('已办结的关切不进 findings', () => {
    const audit = buildConsistencyAudit({
      ...base,
      closedIssues: [{ sourceKey: 'p1', title: '美租定价模型反复调整已定稿', nextStep: '定稿 v3' }],
    });
    expect(audit.findings.map((f) => f.kind)).not.toContain('repeated_unanswered_concerns');
  });

  it('已办结的决策改口也不进 findings', () => {
    const audit = buildConsistencyAudit({
      ...base,
      closedIssues: [{ sourceKey: 'p2', title: '账务体系走银行账户不再用理房通已收口', nextStep: null }],
    });
    expect(audit.findings.map((f) => f.kind)).not.toContain('decision_reversal');
  });

  it('短词重叠不算闭环（避免 3 字误判）', () => {
    const audit = buildConsistencyAudit({
      ...base,
      closedIssues: [{ sourceKey: 'p3', title: '美租', nextStep: null }],
    });
    expect(audit.findings.map((f) => f.kind)).toContain('repeated_unanswered_concerns');
  });

  it('指纹包含已办结集合，办结变化要让缓存失效', () => {
    const a = consistencyMemberHash({ ...base, closedIssues: [] });
    const b = consistencyMemberHash({ ...base, closedIssues: [{ sourceKey: 'p1', title: 'x', nextStep: null }] });
    expect(a).not.toBe(b);
  });

  it('facts 收集时把已办结读进来（不是只喂给模型）', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/consistencyRun.ts');
    const at = src.indexOf('collectConsistencyFacts');
    const body = src.slice(at, src.indexOf('const CONSISTENCY_SYSTEM', at));
    expect(body).toMatch(/ceo_planning_items/);
    expect(body).toMatch(/closedIssues/);
  });
});

describe('G-B10-7 · boardroom-promises 写入路径显式停用', () => {
  it('handler 不再 INSERT ceo_board_promises', () => {
    const src = read('api/src/modules/ceo/pipelines/promptHandlers.ts');
    const at = src.indexOf('export async function handleBoardroomPromises');
    const body = src.slice(at, src.indexOf('/** war-room-formation', at));
    expect(body).not.toMatch(/INSERT INTO ceo_board_promises/);
    expect(body).toMatch(/deprecated|已停用/);
  });

  it('prompt 定义标明停用', () => {
    expect(read('api/src/modules/ceo/prompts/boardroom-promises.ts')).toMatch(/已停用|deprecated/);
  });
});