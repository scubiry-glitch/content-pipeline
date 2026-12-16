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
import { parseTranscript } from '../../../src/modules/meeting-notes/parse/transcriptParser.js';
import { RUN_MODES, parseRunMode } from '../../../src/modules/meeting-notes/types.js';

const TENCENT = `说话人 1 00:00:00
我们先看一下华东的试点情况。
说话人 2 00:00:30
华东两家门店已经开了，客单价比预期高。
说话人 1 00:01:30
那预算要不要再加？`;

it('整理稿中的冒号小标题保留原有轮次，实名和带时间码的发言继续识别', () => {
  const body = ['# 工作总结（整理版）', '打法上：先试点。', '这三点合起来就是：再复核。'].join('\n\n');
  const edited = buildStage0({ content: body });
  expect(edited.turns.map(t => [t.n,t.text,t.speaker])).toEqual([
    [1,'# 工作总结（整理版）',null], [2,'先试点。',null], [3,'再复核。',null],
  ]);
  expect(edited.speakers).toEqual([]);
  const named = buildStage0({ content:'# 交流（整理版）\n\n林宁：我负责核对。' });
  expect(named.speakers.map(s => s.label)).toEqual(['林宁']);
  const timed = buildStage0({ content:'# 交流（整理版）\n\n打法上 00:12\n先试点。' });
  expect(timed.speakers.map(s => s.label)).toEqual(['打法上']);
});

it('保留旧轮次、原文与人物编号，数字会议室账号只接受人工绑定', () => {
  const room = '108-云厅(00:01:15):\n先把基础版本定下来。';
  const content = ['小林(00:01:00):\n先试一下。', room, '小赵(00:01:20):\n请说明预算。'].join('\n\n');
  const run = buildStage0({ content, matchSpeaker: () => ({ tier:'given', personId:'guess' }) });
  expect(run.turns.map(t => [t.n,t.speaker,t.text])).toEqual([
    [1,'p1','先试一下。'], [2,'p3',room], [3,'p2','请说明预算。'],
  ]);
  expect(run.speakers[2]).toMatchObject({ label:'108-云厅', personId:null, turnCount:1 });
  const merged = parseTranscript('小林(00:01:00):\n先试一下。\n' + room);
  expect(merged.segments).toHaveLength(1);
  expect(merged.segments[0].speaker).toBeUndefined();
  expect(parseTranscript('108-云厅(00:98:00):\n附录文字。').participants).toEqual([]);
});

it('识别数字会议室声道与正文同行的发言，保留旧轮次并沿用本场绑定', () => {
  const first = '206-会议室2-说话人01(00:01:01): 我先介绍。';
  const second = '206-会议室2-说话人02(00:01:03): 请给个例子。';
  const content = [first, '小林(00:01:02): 补充一点。', second].join('\n\n');
  const run = buildStage0({content, matchSpeaker: label => label.endsWith('02')
    ? {tier:'meeting_binding', personId:'here'} : {tier:'exact', personId:'other'}});
  expect(run.turns.map(t => [t.n,t.text,t.speaker,t.start])).toEqual([
    [1,first,'p2',61], [2,'补充一点。','p1',62], [3,second,'p3',63],
  ]);
  expect(run.speakers.map(s => [s.label,s.personId,s.turnCount])).toEqual([
    ['小林','other',1], ['206-会议室2-说话人01',null,1], ['206-会议室2-说话人02','here',1],
  ]);
  const mixed = parseTranscript('小林(00:01:00): 意见如下。\n' + second);
  expect(mixed.segments).toHaveLength(1);
  expect(mixed.segments[0]).toMatchObject({text:'意见如下。\n' + second});
  expect(mixed.segments[0].speaker).toBeUndefined();
  const mixedFormats = buildStage0({content: [first,'106-云厅(00:01:04):\n收到。'].join('\n\n')});
  expect(mixedFormats.speakers.map(s => s.label)).toEqual(['106-云厅','206-会议室2-说话人01']);
  expect(mixedFormats.turns.map(t => t.speaker)).toEqual(['p2','p1']);
});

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
  it('uses timestamped @speaker blocks in exported minutes without assigning upload metadata to a speaker', () => {
    const content = ['# 智能纪要：接口交付', '上传时间：2026-06-03 16:00',
      '@说话人 1  00:08\n收到。', '@说话人 2  01:15\n收到。',
      '@说话人 1  01:26\n下周确认。', '> （注：部分内容可能由 AI 生成）'].join('\n\n');
    const s = buildStage0({content, matchSpeaker: () => ({tier:'exact',personId:'other-meeting'})});
    expect(s.speakers.map(p => [p.label, p.turnCount, p.personId])).toEqual([
      ['说话人 1', 2, null], ['说话人 2', 1, null],
    ]);
    expect(s.turns.map(t => [t.n,t.speaker,t.text])).toEqual([
      [1,null,'# 智能纪要：接口交付'],[2,null,'2026-06-03 16:00'],
      [3,'p1','@说话人 1  00:08\n收到。'],[4,'p2','@说话人 2  01:15\n收到。'],
      [5,'p1','@说话人 1  01:26\n下周确认。'],[6,null,'> （注：部分内容可能由 AI 生成）'],
    ]);
    expect(parseTranscript(content).sourceSpeech?.map(s => [s.line,s.start,s.text])).toEqual([
      [6,8,'收到。'],[9,75,'收到。'],[12,86,'下周确认。'],
    ]);
  });
  it('保留纯数字会议账号的原引文，只允许本场已确认的绑定', () => {
    const line = '073(00:00:15):\n试点先做巡检。';
    const content = ['小林(00:00:10):\n选哪个场景？',line,'小李(00:00:24):\n下周看效果。'].join('\n\n');
    const run = buildStage0({content, matchSpeaker: () => ({tier:'exact', personId:'unrelated'})});
    expect(run.turns.map(t=>[t.n,t.speaker,t.text])).toEqual([[1,'p1','选哪个场景？'],[2,'p3',line],[3,'p2','下周看效果。']]);
    expect(run.speakers[2]).toMatchObject({label:'073',personId:null,turnCount:1});
    expect(parseTranscript('073(00:99:10):\n附注。').participants).toEqual([]);
  });

  it('录音导出只采集逐字稿的发言，保留物理行号并换算跨日时间', () => {
    const lines = ['---', 'cssclasses:', '  - voice-recording', 'date: 2026-11-26 23:59:55',
      'duration: 20', 'meeting_id: example', 'speakers: 未发言', '---',
      '## 实时总结', '`23:59:56` **假声道** 摘要。', '## 逐字稿', '',
      '`23:59:58` **说话人A** 请核对。', '', '`00:00:03` **说话人B** 已核对。',
      '## 备注', '`00:00:04` **未发言** 附注。'];
    const content = lines.join('\r\n');
    expect(parseTranscript(content).sourceSpeech?.map(s => [s.speaker, s.start, s.line])).toEqual([
      ['说话人A', 3, 13], ['说话人B', 8, 15],
    ]);
    const run = buildStage0({content, matchSpeaker: () => ({tier: 'exact', personId: 'unrelated'})});
    expect(run.speakers.map(s => [s.label, s.personId, s.turnCount])).toEqual([
      ['说话人A', null, 1], ['说话人B', null, 1],
    ]);
    expect(parseTranscript(lines.slice(0, 10).join('\n')).participants).toEqual([]);
  });

  it('Get达人只按原文中的声道识别发言，并保留旧段落的引文位置', () => {
    const lines = ['Get达人', '', '📑 智能总结', '', '渠道选择：两个团队讨论销售方式', '',
      '原文', '', '', '🟢 说话人1 [00:00:02] 我来介绍渠道。', '',
      '🟥 说话人2 [00:00:06] 先考虑经销商。', '', '🟢 说话人1 [00:00:10] 同意。'];
    const content = lines.join('\r\n');
    const parsed = parseTranscript(content);
    expect(parsed.sourceSpeech?.map(s => s.line)).toEqual([10, 12, 14]);
    const result = buildStage0({content, matchSpeaker: label => label === '说话人1'
      ? {tier: 'exact', personId: 'other-meeting'} : {tier: 'meeting_binding', personId: 'confirmed-here'}});
    expect(result.speakers.map(s => [s.label, s.personId, s.turnCount, s.durationSec])).toEqual([
      ['说话人1', null, 2, 4], ['说话人2', 'confirmed-here', 1, 4],
    ]);
    expect(result.turns.map(t => [t.n, t.speaker, t.text])).toEqual([
      [1, null, 'Get达人'], [2, null, '📑 智能总结'], [3, null, '两个团队讨论销售方式'],
      [4, null, '原文'], [5, 'p1', lines[9]], [6, 'p2', lines[11]], [7, 'p1', lines[13]],
    ]);
  });

  it('Get达人 Markdown 只从原文读取转义时间戳和跨行发言，目录时间不进入名单', () => {
    const lines = ['Get达人', '', '# 智能总结', '', '[00:00:24](https://getnotes.seek:24) **议题**',
      '', '# 原文', '', '🟢 说话人1 \\[00:00:02\\]', '先核对交付范围。', '', '也请确认期限。',
      '', '🔵 说话人2 \\[00:00:08\\] 我来确认期限。', '', '🟢 说话人1 \\[00:00:19\\]',
      '## 附注', '这行属于附注。'];
    const content = lines.join('\r\n');
    const speech = parseTranscript(content).sourceSpeech!;
    expect(speech.map(s => [s.speaker, s.line, s.endLine, s.text])).toEqual([
      ['说话人1', 10, 12, '先核对交付范围。\n也请确认期限。'], ['说话人2', 14, 14, '我来确认期限。'],
    ]);
    const stage0 = buildStage0({content});
    expect(stage0.speakers.map(s => [s.label, s.turnCount])).toEqual([['说话人1', 1], ['说话人2', 1]]);
    expect(stage0.turns.find(t => t.text === '也请确认期限。')?.speaker).toBe('p1');
    expect(stage0.turns.find(t => t.text.includes('getnotes.seek'))?.speaker).toBeNull();
    expect(parseTranscript(lines.slice(0, 9).join('\n')).participants).toEqual([]);
  });

  it('同一旧段落包含多个声道时保持原有文本与编号，每个声道仍有统计', () => {
    const first = '🟢 说话人1 [00:00:03] 我有一个问题。';
    const second = '🟣 说话人2 [00:00:12] 我来回答。';
    const text = ['Get达人', '📑 智能总结', '原文', first + '\n' + second].join('\n\n');
    const result = buildStage0({content: text});
    expect(result.turns.at(-1)).toMatchObject({n: 4, speaker: null, text: first + '\n' + second});
    expect(result.speakers.map(s => [s.label, s.turnCount])).toEqual([['说话人1', 1], ['说话人2', 1]]);
  });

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
