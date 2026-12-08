import { describe, expect, it } from 'vitest';
import {
  applySemanticGroups,
  questionSetHash,
  parseSemanticGroups,
  type SemanticQuestion,
} from '../../../src/modules/content-library/storylines/semanticMerge.js';
import { topicKey, type TopicLineageInput } from '../../../src/modules/content-library/storylines/engine.js';

const Q: SemanticQuestion[] = [
  { id: 'q1', text: 'C端上线核心亮点到底选哪个', meetingId: 'm1', at: '2026-11-13' },
  { id: 'q2', text: '1月1号上线发布会讲什么、亮点是什么', meetingId: 'm2', at: '2026-11-26' },
  { id: 'q3', text: '1月1日具体上线内容待明确', meetingId: 'm2', at: '2026-11-26' },
  { id: 'q4', text: '房源信息不准确导致多扣钱如何处理', meetingId: 'm3', at: '2026-11-24' },
];

function topic(id: string, text: string, meeting: string, at: string, health: TopicLineageInput['healthState'] = 'alive'): TopicLineageInput {
  return {
    topic: text,
    sourceQuestionId: id,
    birthMeetingId: meeting,
    healthState: health,
    lastActiveAt: at,
    chain: [{ meeting_id: meeting, role: 'birth', at }],
    mentionCount: 1,
  };
}

describe('questionSetHash', () => {
  it('与顺序无关，文字变化则变化', () => {
    const a = questionSetHash(Q);
    expect(questionSetHash([...Q].reverse())).toBe(a);
    expect(questionSetHash([{ ...Q[0], text: '改过' }, ...Q.slice(1)])).not.toBe(a);
  });
});

describe('parseSemanticGroups 校验 LLM 输出', () => {
  it('只保留跨 ≥2 场会议、id 合法且不重复使用的组', () => {
    const raw = JSON.stringify({
      groups: [
        { label: '1月1日上线内容与亮点', question_ids: ['q1', 'q2', 'q3'] },
        { label: '同一场会议内', question_ids: ['q2', 'q3'] },        // q2/q3 已被用过
        { label: '单条', question_ids: ['q4'] },                     // 少于 2 条
        { label: '幻觉 id', question_ids: ['q4', 'qX'] },             // qX 不存在 → 只剩 1 条
      ],
    });
    expect(parseSemanticGroups(raw, Q)).toEqual([
      { label: '1月1日上线内容与亮点', questionIds: ['q1', 'q2', 'q3'] },
    ]);
  });

  it('同一场会议内的近义问题不单独成线', () => {
    const raw = JSON.stringify({ groups: [{ label: 'x', question_ids: ['q2', 'q3'] }] });
    expect(parseSemanticGroups(raw, Q)).toEqual([]);
  });

  it('容忍 ```json 包裹；坏 JSON 返回空', () => {
    expect(parseSemanticGroups('```json\n{"groups":[{"label":"a","question_ids":["q1","q4"]}]}\n```', Q)).toHaveLength(1);
    expect(parseSemanticGroups('不是 JSON', Q)).toEqual([]);
  });

  it('标签截断到 40 字，空标签用第一条问题', () => {
    const raw = JSON.stringify({ groups: [{ label: '', question_ids: ['q4', 'q1'] }] });
    expect(parseSemanticGroups(raw, Q)[0].label).toBe('C端上线核心亮点到底选哪个');
  });
});

describe('applySemanticGroups', () => {
  const topics = [
    topic('q1', Q[0].text, 'm1', '2026-11-13T00:00:00Z', 'endangered'),
    topic('q2', Q[1].text, 'm2', '2026-11-26T00:00:00Z'),
    topic('q3', Q[2].text, 'm2', '2026-11-26T00:00:00Z'),
    topic('q4', Q[3].text, 'm3', '2026-11-24T00:00:00Z'),
  ];

  it('组内问题合成一条线：链条并集、最早出生为锚点、最晚活跃定健康度', () => {
    const out = applySemanticGroups(topics, [{ label: '1月1日上线内容与亮点', questionIds: ['q2', 'q1', 'q3'] }]);
    expect(out).toHaveLength(2);
    const merged = out.find((t) => t.identityKey)!;
    expect(merged.topic).toBe('1月1日上线内容与亮点');
    expect(merged.identityKey).toBe('sem:q1');
    expect(merged.birthMeetingId).toBe('m1');
    expect(merged.healthState).toBe('alive');
    expect(merged.lastActiveAt).toBe('2026-11-26T00:00:00Z');
    expect(merged.mentionCount).toBe(2);
    expect(merged.chain.map((e) => e.meeting_id)).toEqual(['m1', 'm2', 'm2']);
    expect(merged.chain.filter((e) => e.role === 'birth')).toHaveLength(1);
    expect(merged.absorbs!.sort()).toEqual(
      [topicKey(Q[0].text), topicKey(Q[1].text), topicKey(Q[2].text), 'sem:q2', 'sem:q3'].sort(),
    );
    expect(out.find((t) => t.sourceQuestionId === 'q4')).toBe(topics[3]);
  });

  it('组里只剩 1 条在本次输入中 → 不合并，原样保留', () => {
    const out = applySemanticGroups(topics.slice(1), [{ label: 'x', questionIds: ['q1', 'q4'] }]);
    expect(out).toEqual(topics.slice(1));
  });

  it('应用时组内只剩 1 场会议（文档已被映射为同一场）→ 不合并', () => {
    const sameMeeting = [topic('q2', Q[1].text, 'm2', '2026-11-26T00:00:00Z'), topic('q3', Q[2].text, 'm2', '2026-11-26T00:00:00Z')];
    expect(applySemanticGroups(sameMeeting, [{ label: 'x', questionIds: ['q2', 'q3'] }])).toEqual(sameMeeting);
  });

  it('已带入的文档和讨论保留在合并线上，同一引用只出现一次', () => {
    const evidence = (sourceKind: 'document' | 'discussion') => ({
      sourceKind, sourceId: 'same', role: 'evidence', decisionId: null, at: null, pinned: false, event: {},
    });
    const source = [
      { ...topics[0], extraMembers: [evidence('document')] },
      { ...topics[1], extraMembers: [evidence('document'), evidence('discussion')] },
    ];
    const [line] = applySemanticGroups(source, [{ label: '共同议题', questionIds: ['q1','q2'] }]);
    expect(line.extraMembers?.map(m => m.sourceKind).sort()).toEqual(['discussion','document']);
  });

  it('没有分组时原样返回', () => {
    expect(applySemanticGroups(topics, [])).toEqual(topics);
  });
});
