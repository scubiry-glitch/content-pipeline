/** ADR-006 阶段 2b：分组建议打分（纯函数） */
import { describe, it, expect } from 'vitest';
import {
  buildSuggestContext,
  evaluateSuggestions,
  pickSuggestions,
  scoreMeeting,
  type SuggestInputs,
} from '../../../src/modules/meeting-notes/scope/suggestScorer.js';

const scopes: SuggestInputs['scopes'] = [
  { id: 'p-mz', kind: 'project', name: '美租', names: ['美租'] },
  { id: 'p-gy', kind: 'project', name: '贵阳旅居', names: ['贵阳旅居', '贵州候鸟'] },
  { id: 'p-x', kind: 'project', name: '惠居', names: ['惠居'] },
  { id: 'c-js', kind: 'client', name: '江苏银行', names: ['江苏银行'] },
];
const base = (over: Partial<SuggestInputs> = {}): SuggestInputs => ({
  scopes,
  bindings: [],
  participants: [],
  personNames: {},
  lines: [],
  ...over,
});
const meeting = (id: string, title = '', body = '') => ({ id, title, body });
const top = (inputs: SuggestInputs, m: ReturnType<typeof meeting>, kind: 'project' | 'client') =>
  pickSuggestions(scoreMeeting(buildSuggestContext(inputs), m), kind);

describe('S1 名称 / 别名出现', () => {
  it('标题提到的分组排第一，理由写明', () => {
    const s = top(base(), meeting('m1', '美租周会', '讨论了惠居的进展'), 'project');
    expect(s.map((x) => x.scopeId)).toEqual(['p-mz', 'p-x']);
    expect(s[0].reasons[0]).toMatchObject({ signal: 'mention', text: '标题提到「美租」' });
    expect(s[1].reasons[0].text).toBe('正文提到「惠居」1 次');
  });
  it('别名也算', () => {
    const s = top(base(), meeting('m1', '', '贵州候鸟项目复盘，贵州候鸟二期'), 'project');
    expect(s[0]).toMatchObject({ scopeId: 'p-gy' });
    expect(s[0].reasons[0].text).toBe('正文提到「贵州候鸟」2 次');
  });
  it('英文名按整词、不分大小写匹配：「AI」不命中 email / said', () => {
    const inputs = base({ scopes: [{ id: 'p-ai', kind: 'project', name: 'AI产品线', names: ['AI产品线', 'ai'] }] });
    expect(top(inputs, meeting('m1', '', 'please email me, he said'), 'project')).toEqual([]);
    const s = top(inputs, meeting('m1', '', '讨论 AI 落地，ai助手，Ai-native'), 'project');
    expect(s[0].reasons[0].text).toBe('正文提到「ai」3 次');
  });
  it('什么都没提到 → 没有建议', () => {
    expect(top(base(), meeting('m1', '周会', '无关内容'), 'project')).toEqual([]);
  });
});

describe('S2 参会人历史', () => {
  it('参会人常去的分组被建议，且不使用本场自己的绑定（留一法）', () => {
    const inputs = base({
      bindings: [
        { meetingId: 'm2', scopeId: 'p-mz' },
        { meetingId: 'm3', scopeId: 'p-mz' },
        { meetingId: 'm1', scopeId: 'p-x' }, // 本场自己的绑定不应参与
      ],
      participants: [
        { meetingId: 'm1', personId: 'u1' },
        { meetingId: 'm1', personId: 'u2' },
        { meetingId: 'm2', personId: 'u1' },
        { meetingId: 'm3', personId: 'u2' },
      ],
      personNames: { u1: '张三', u2: '李四' },
    });
    const s = top(inputs, meeting('m1'), 'project');
    expect(s.map((x) => x.scopeId)).toEqual(['p-mz']);
    expect(s[0].reasons[0]).toMatchObject({ signal: 'people', text: '参会人 张三、李四 参加过该分组的 2 场会议' });
  });
});

describe('S3 故事线', () => {
  it('本场问题所在故事线上，已归类会议的分组分布', () => {
    const inputs = base({
      bindings: [
        { meetingId: 'm2', scopeId: 'p-gy' },
        { meetingId: 'm3', scopeId: 'p-gy' },
        { meetingId: 'm4', scopeId: 'p-mz' },
      ],
      lines: [{ label: '贵阳旅居运营', meetingIds: ['m1', 'm2', 'm3', 'm4', 'm5'] }],
    });
    const s = top(inputs, meeting('m1'), 'project');
    expect(s.map((x) => x.scopeId)).toEqual(['p-gy', 'p-mz']);
    expect(s[0].reasons[0]).toMatchObject({ signal: 'storyline', text: '问题所在故事线「贵阳旅居运营」里 2/3 场已归类会议属于该分组' });
  });
});

describe('组合与挑选', () => {
  it('多个信号叠加的分组胜出；分数按各信号最大值归一后相加', () => {
    const inputs = base({
      bindings: [{ meetingId: 'm2', scopeId: 'p-gy' }],
      participants: [
        { meetingId: 'm1', personId: 'u1' },
        { meetingId: 'm2', personId: 'u1' },
      ],
      personNames: { u1: '张三' },
    });
    // 美租 标题被提到（S1 最高），贵阳旅居 正文提到 + 参会人
    const s = top(inputs, meeting('m1', '美租', '贵阳旅居'), 'project');
    expect(s[0].scopeId).toBe('p-gy');
    expect(s[0].score).toBeGreaterThan(s[1].score);
    expect(s[0].reasons.map((r) => r.signal)).toEqual(['people', 'mention']);
  });

  it('按类型过滤、排除已驳回、最多 3 个、名次与领先倍数', () => {
    const ctx = buildSuggestContext(base());
    const scores = scoreMeeting(ctx, meeting('m1', '', '美租 美租 美租 美租 贵阳旅居 贵阳旅居 惠居 江苏银行'));
    const all = pickSuggestions(scores, 'project');
    expect(all.map((x) => [x.scopeId, x.rank])).toEqual([['p-mz', 1], ['p-gy', 2], ['p-x', 3]]);
    expect(all[0].lead).toBeCloseTo(2, 5);
    expect(all[1].lead).toBeNull();
    expect(pickSuggestions(scores, 'project', { exclude: new Set(['p-mz']) }).map((x) => x.scopeId)).toEqual(['p-gy', 'p-x']);
    expect(pickSuggestions(scores, 'project', { limit: 1 })).toHaveLength(1);
    // 低于最低分的不出；领先倍数仍按真实第二名算
    const strong = pickSuggestions(scores, 'project', { minScore: 0.4 });
    expect(strong.map((x) => x.scopeId)).toEqual(['p-mz', 'p-gy']);
    expect(strong[0].lead).toBeCloseTo(2, 5);
    expect(pickSuggestions(scores, 'client').map((x) => x.scopeId)).toEqual(['c-js']);
    expect(pickSuggestions(scores, 'client')[0].lead).toBeNull();
  });
});

describe('evaluateSuggestions：对已绑定会议回放', () => {
  it('统计覆盖、首选命中、前三命中', () => {
    const inputs = base({
      bindings: [
        { meetingId: 'm1', scopeId: 'p-mz' },
        { meetingId: 'm2', scopeId: 'p-gy' },
        { meetingId: 'm3', scopeId: 'c-js' },
      ],
    });
    const meetings = [
      meeting('m1', '美租', ''), // 命中
      meeting('m2', '惠居', '贵阳旅居'), // 前三命中、首选不中
      meeting('m3', '', ''), // 没有建议
    ];
    const r = evaluateSuggestions(buildSuggestContext(inputs), meetings);
    expect(r.project).toMatchObject({ samples: 2, covered: 2, top1: 1, top3: 2 });
    expect(r.client).toMatchObject({ samples: 1, covered: 0, top1: 0, top3: 0 });
    // 带最低分：只有单个信号时得分最高为 1，最低分 1.5 时都不出建议
    const strict = evaluateSuggestions(buildSuggestContext(inputs), meetings, { minScore: 1.5 });
    expect(strict.project).toMatchObject({ samples: 2, covered: 0 });
  });
});
