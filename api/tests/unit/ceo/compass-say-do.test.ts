/**
 * 罗盘 · 言行对账（CEO 房间标志 AI 功能 P5-1）
 * 纯函数部分：模型归类结果解析、确定性统计与发现、输入指纹
 */
import { describe, it, expect } from 'vitest';
import {
  parseAssignments,
  buildSayDoAudit,
  sayDoMemberHash,
  type SayDoFacts,
} from '../../../src/modules/ceo/rooms/compass/sayDo.js';
import { collectSayDoFacts } from '../../../src/modules/ceo/rooms/compass/sayDoRun.js';

const facts: SayDoFacts = {
  windowWeeks: 12,
  lines: [
    { id: 'L-main-a', name: '美租', kind: 'main', description: '' },
    { id: 'L-main-b', name: '养老', kind: 'main', description: '' },
    { id: 'L-drift', name: '数据外输', kind: 'drift', description: '' },
  ],
  meetings: [
    { id: 'm1', title: '美租周会', date: '2026-11-01', scopes: [] },
    { id: 'm2', title: '贵阳旅居上线', date: '2026-11-02', scopes: ['贵阳旅居'] },
    { id: 'm3', title: '贵阳旅居复盘', date: '2026-11-03', scopes: ['贵阳旅居'] },
    { id: 'm4', title: '贵阳旅居定价', date: '2026-11-04', scopes: ['贵阳旅居'] },
    { id: 'm5', title: '成都数据服务', date: '2026-11-05', scopes: [] },
    { id: 'm6', title: '贵州数据服务', date: '2026-11-06', scopes: [] },
  ],
  overturned: [
    {
      counterfactualId: 'cf1', rejectedPath: '用消费贷承接装修需求',
      rejectedIn: { meetingId: 'm0', title: '装修贷讨论', date: '2026-07-08' },
      supportedIn: { meetingId: 'm9', title: '信贷对标', date: '2026-08-06' },
      quote: '消费贷完胜装修贷', status: 'active',
    },
  ],
};

describe('parseAssignments', () => {
  it('解析 {"a":[[会议序号, 主线序号]]}，0 = 不属于任何主线；越界与重复忽略；容忍代码块', () => {
    const text = '```json\n{"a":[[1,1],[2,0],[3,0],[4,0],[5,3],[6,3],[7,1],[1,2]]}\n```';
    const m = parseAssignments(text, facts);
    expect(m.get('m1')).toBe('L-main-a');
    expect(m.get('m2')).toBeNull();
    expect(m.get('m5')).toBe('L-drift');
    expect(m.size).toBe(6);
  });

  it('无法解析时返回空映射（由调用方判失败）', () => {
    expect(parseAssignments('not json', facts).size).toBe(0);
  });
});

describe('buildSayDoAudit', () => {
  const assignments = new Map<string, string | null>([
    ['m1', 'L-main-a'], ['m2', null], ['m3', null], ['m4', null], ['m5', 'L-drift'], ['m6', 'L-drift'],
  ]);
  const audit = buildSayDoAudit(facts, assignments);

  it('按主线统计会议数与占比', () => {
    const a = audit.lines.find((l) => l.id === 'L-main-a')!;
    expect(a).toMatchObject({ meetings: 1, share: 1 / 6 });
    expect(audit.totals).toMatchObject({ meetings: 6, mainShare: 1 / 6, unmappedShare: 3 / 6 });
  });

  it('发现：主线零投入、不在战略里的热点（按项目聚类）、漂移压过主线、被否方案翻案', () => {
    const kinds = audit.findings.map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(['main_starved', 'unmapped_hotspot', 'drift_heavy', 'overturned']));
    const starved = audit.findings.find((f) => f.kind === 'main_starved')!;
    expect(starved.text).toContain('养老');
    const hot = audit.findings.find((f) => f.kind === 'unmapped_hotspot')!;
    expect(hot.text).toContain('贵阳旅居');
    expect(hot.evidence.map((e) => e.meetingId)).toEqual(['m2', 'm3', 'm4']);
    const ov = audit.findings.find((f) => f.kind === 'overturned')!;
    expect(ov.evidence[0].meetingId).toBe('m9');
    expect(ov.text).toContain('1 个已确认');
  });

  it('发现按严重度排序（high 在前）', () => {
    const order = { high: 0, medium: 1, low: 2 } as const;
    const sev = audit.findings.map((f) => order[f.severity]);
    expect([...sev].sort((x, y) => x - y)).toEqual(sev);
  });
});

describe('sayDoMemberHash', () => {
  it('与顺序无关；会议或主线变化则改变', () => {
    const h1 = sayDoMemberHash(facts);
    const h2 = sayDoMemberHash({ ...facts, meetings: [...facts.meetings].reverse() });
    const h3 = sayDoMemberHash({ ...facts, meetings: facts.meetings.slice(1) });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});

describe('G-R3 · 被推翻的方案：时间窗与严重度', () => {
  const ov = (id: string, supportedId: string, status = 'active') => ({
    counterfactualId: id, rejectedPath: `方案${id}`,
    rejectedIn: { meetingId: 'm0', title: '否决会', date: '2026-10-01' },
    supportedIn: { meetingId: supportedId, title: '支持会', date: '2026-11-20' },
    quote: null, status,
  });
  const assignments = new Map<string, string | null>([
    ['m1', 'L-main-a'], ['m2', null], ['m3', null], ['m4', null], ['m5', 'L-drift'], ['m6', 'L-drift'],
  ]);
  const sev = (o: SayDoFacts['overturned']) =>
    buildSayDoAudit({ ...facts, overturned: o }, assignments).findings.find((f) => f.kind === 'overturned')?.severity;

  it('单个已确认、且支持会议不在主线上：medium（旧实现 1 个即 high）', () => {
    expect(sev([ov('a', 'm9')])).toBe('medium');
  });
  it('≥2 个已确认：high', () => {
    expect(sev([ov('a', 'm9'), ov('b', 'm8')])).toBe('high');
  });
  it('支持会议归在主线上：即使只有 1 个也 high', () => {
    expect(sev([ov('a', 'm1')])).toBe('high');
  });
  it('只有待复核（proposed）：medium', () => {
    expect(sev([ov('a', 'm9', 'proposed'), ov('b', 'm8', 'proposed')])).toBe('medium');
  });
  it('取数只看近 N 周出现支持的翻案（旧实现不限时间）', async () => {
    const seen: Array<{ sql: string; params?: unknown[] }> = [];
    const db = { query: async (sql: string, params?: unknown[]) => { seen.push({ sql, params }); return { rows: [] }; } };
    const now = new Date('2026-12-11T00:00:00Z');
    await collectSayDoFacts(db, 'ws-1', { now, weeks: 12 });
    const q = seen.find((x) => x.sql.includes('mn_relations'))!;
    expect(q.sql).toMatch(/sm\.meeting_date > \$2::timestamptz - make_interval\(weeks => \$3::int\)/);
    expect(q.params).toEqual(['ws-1', now.toISOString(), 12]);
  });
});
