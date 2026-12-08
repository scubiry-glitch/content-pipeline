/**
 * ADR-005 G1.2 · staged 模式 Stage 0（纯函数）
 *
 * - 发言切分并编号：`[#t12 p2] 原文`
 * - speakingPct / 时长由代码计算
 * - 长转写按发言打包分段（每段 ≤ maxSegmentChars，相邻段重叠若干 turn），所有分段拼起来覆盖全文
 * - 注入花名册（P:xx）与主体注册表（E:xx）短 ID；说话人先走 matcher
 */
import { describe, it, expect } from 'vitest';
import { buildStage0, renderTurn } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { RUN_MODES, parseRunMode } from '../../../src/modules/meeting-notes/types.js';

const TENCENT = `说话人 1 00:00:00
我们先看一下华东的试点情况。
说话人 2 00:00:30
华东两家门店已经开了，客单价比预期高。
说话人 1 00:01:30
那预算要不要再加？`;

describe('RunMode', () => {
  it('包含 staged，parseRunMode 未知值回退默认', () => {
    expect(RUN_MODES).toContain('staged');
    expect(parseRunMode('staged')).toBe('staged');
    expect(parseRunMode('api-oneshot')).toBe('api-oneshot');
    expect(parseRunMode('bogus')).toBe('multi-axis');
    expect(parseRunMode(undefined, 'api-oneshot')).toBe('api-oneshot');
  });
});

describe('buildStage0 · turns 与发言统计', () => {
  it('腾讯会议格式：编号、speaker 键、按时长计算 speakingPct', () => {
    const s0 = buildStage0({ content: TENCENT });
    expect(s0.turns.map((t) => [t.n, t.speaker])).toEqual([[1, 'p1'], [2, 'p2'], [3, 'p1']]);
    expect(renderTurn(s0.turns[1])).toBe('[#t2 p2] 华东两家门店已经开了，客单价比预期高。');
    const p1 = s0.speakers.find((s) => s.key === 'p1')!;
    const p2 = s0.speakers.find((s) => s.key === 'p2')!;
    expect(p1.label).toBe('说话人1');
    expect(p1.turnCount).toBe(2);
    // t1: 0→30s（30s），t2: 30→90s（60s），t3 无结束时间按 0 计
    expect(p1.durationSec).toBe(30);
    expect(p2.durationSec).toBe(60);
    expect(p1.speakingPct + p2.speakingPct).toBeCloseTo(100, 0);
    expect(p2.speakingPct).toBeCloseTo(66.7, 1);
    expect(s0.stats).toMatchObject({ turnCount: 3, speakerCount: 2, durationSec: 90 });
  });

  it('没有时间戳时 speakingPct 按字数计算', () => {
    const s0 = buildStage0({ content: '张三：一二三四五六七八九十\n李四：一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十' });
    const z = s0.speakers.find((s) => s.label === '张三')!;
    const l = s0.speakers.find((s) => s.label === '李四')!;
    expect(z.durationSec).toBeNull();
    expect(z.speakingPct).toBe(25);
    expect(l.speakingPct).toBe(75);
  });

  it('空内容：没有 turn、没有分段', () => {
    const s0 = buildStage0({ content: '   ' });
    expect(s0.turns).toEqual([]);
    expect(s0.segments).toEqual([]);
    expect(s0.stats.turnCount).toBe(0);
  });
});

describe('buildStage0 · 花名册与主体注册表', () => {
  it('泛称不能单独引入机构，明确提及时只传递可辨别的别名', () => {
    const entities = [{ id: 'org-a', name: '远山科技', aliases: ['我们', '公司', ' 集团 ', '企业', '远山云'] }];
    const generic = buildStage0({ entities, content: '我们公司和集团本周有企业培训。' });
    expect(generic.entities).toEqual([]);
    expect(generic.refMap.entities).toEqual({});
    for (const mention of ['远山科技', '远山云']) {
      const named = buildStage0({ entities, content: `我们与${mention}确认了日期。` });
      expect(named.entities).toMatchObject([{ id: 'org-a', aliases: ['远山云'] }]);
      expect(named.refMap.entities).toEqual({ 'E:01': 'org-a' });
    }
  });

  const people = [
    { id: 'u-li', canonicalName: '李四', aliases: ['老李'] },
    { id: 'u-zhang', canonicalName: '张三', aliases: [] },
    { id: 'u-wang', canonicalName: '王五', aliases: [] }, // 本场没出现
  ];
  const content = '张三：华东试点要不要加预算？\n李四：先看贝壳那边的数据，老李我觉得可以。';

  it('说话人先走 matcher；命中的 speaker 带 personRef；只注入本场出现过的人', () => {
    const s0 = buildStage0({
      content,
      people,
      matchSpeaker: (label) => (label === '张三' ? { personId: 'u-zhang', tier: 'exact' } : { personId: null, tier: 'none' }),
    });
    expect(s0.people.map((p) => p.name)).toEqual(['张三', '李四']); // 匹配到的说话人优先，其次按姓名
    expect(s0.people.map((p) => p.ref)).toEqual(['P:01', 'P:02']);
    const zs = s0.speakers.find((s) => s.label === '张三')!;
    expect(zs).toMatchObject({ personId: 'u-zhang', personRef: 'P:01', matchTier: 'exact' });
    expect(s0.speakers.find((s) => s.label === '李四')!.personRef).toBeNull();
    expect(s0.refMap.people).toEqual({ 'P:01': 'u-zhang', 'P:02': 'u-li' });
  });

  it('短 ID 与输入顺序无关（稳定）', () => {
    const a = buildStage0({ content, people });
    const b = buildStage0({ content, people: [...people].reverse() });
    expect(a.people).toEqual(b.people);
  });

  it('主体只注入在转写中出现过的，按出现次数排序', () => {
    const s0 = buildStage0({
      content: content + '\n张三：贝壳和链家都要谈，贝壳优先。',
      entities: [
        { id: 'e-lj', name: '链家', type: 'company' },
        { id: 'e-bk', name: '贝壳', type: 'company', aliases: ['贝壳找房'] },
        { id: 'e-x', name: '字节跳动', type: 'company' },
      ],
    });
    expect(s0.entities.map((e) => [e.ref, e.name])).toEqual([['E:01', '贝壳'], ['E:02', '链家']]);
    expect(s0.refMap.entities).toEqual({ 'E:01': 'e-bk', 'E:02': 'e-lj' });
  });
});

describe('buildStage0 · 长转写分段不丢内容', () => {
  function longTranscript(turns: number, charsPerTurn: number): string {
    const lines: string[] = [];
    for (let i = 0; i < turns; i++) {
      const who = i % 3 === 0 ? '张三' : i % 3 === 1 ? '李四' : '王五';
      lines.push(`${who}：第${i}段${'内容'.repeat(Math.floor(charsPerTurn / 2))}`);
    }
    return lines.join('\n');
  }

  it('每段不超过上限（单个超长 turn 也会被切开），所有 turn 都被覆盖且相邻段有重叠', () => {
    const content = longTranscript(400, 600) + '\n张三：' + '超长发言'.repeat(9000);
    const s0 = buildStage0({ content, maxSegmentChars: 20000, overlapTurns: 2 });
    expect(s0.segments.length).toBeGreaterThan(5);
    for (const seg of s0.segments) expect(seg.chars).toBeLessThanOrEqual(20000);
    const covered = new Set<number>();
    for (const seg of s0.segments) for (let n = seg.fromTurn; n <= seg.toTurn; n++) covered.add(n);
    expect(covered.size).toBe(s0.turns.length);
    for (let i = 1; i < s0.segments.length; i++) {
      expect(s0.segments[i].fromTurn).toBeLessThanOrEqual(s0.segments[i - 1].toTurn);
    }
    // 原文里每个“第 i 段”都能在分段文本里找到
    const joined = s0.segments.map((s) => s.text).join('\n');
    for (let i = 0; i < 400; i++) expect(joined.includes(`第${i}段`)).toBe(true);
    // 超长发言被切成多个 turn，字数总和不变
    const longTurns = s0.turns.filter((t) => t.text.startsWith('超长发言') || t.text.includes('超长发言'));
    expect(longTurns.length).toBeGreaterThan(1);
    expect(longTurns.reduce((n, t) => n + t.text.length, 0)).toBe('超长发言'.length * 9000);
  });

  it('短会议只有一段', () => {
    const s0 = buildStage0({ content: TENCENT });
    expect(s0.segments).toHaveLength(1);
    expect(s0.segments[0]).toMatchObject({ index: 0, fromTurn: 1, toTurn: 3 });
    expect(s0.segments[0].text.split('\n')[0]).toBe('[#t1 p1] 我们先看一下华东的试点情况。');
  });
});
