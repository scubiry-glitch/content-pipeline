import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  mergeStoryline,
  topicKey,
  type StorylineMember,
  type StorylineState,
  type TopicLineageInput,
} from '../../../src/modules/content-library/storylines/engine.js';

const M1 = '11111111-1111-1111-1111-111111111111';
const M2 = '22222222-2222-2222-2222-222222222222';
const M3 = '33333333-3333-3333-3333-333333333333';

function input(topic: string, chain: TopicLineageInput['chain'], over: Partial<TopicLineageInput> = {}): TopicLineageInput {
  const last = chain.map((e) => e.at).filter(Boolean).sort().pop() ?? null;
  return { topic, birthMeetingId: chain[0]?.meeting_id ?? null, healthState: 'alive', lastActiveAt: last as string | null,
    chain, mentionCount: new Set(chain.map((e) => e.meeting_id)).size, ...over };
}

const birth = { meeting_id: M1, role: 'birth', at: '2026-10-01T00:00:00.000Z' };
const mention = { meeting_id: M2, role: 'mention', at: '2026-11-01T00:00:00.000Z' };
const decision = { meeting_id: M3, role: 'decision', at: '2026-11-20T00:00:00.000Z', decision_id: 'D9' };

function fold(events: TopicLineageInput[]): StorylineState | null {
  return events.reduce<StorylineState | null>((s, e) => mergeStoryline(s, e), null);
}

describe('故事线护栏', () => {
  it('乱序与重放得到相同的标签、成员与顺序', () => {
    const a = input('渠道定价策略', [birth]);
    const b = input('渠道定价策略', [birth, mention]);
    const c = input('渠道定价策略', [birth, mention, decision]);
    const ordered = fold([a, b, c]);
    const shuffled = fold([c, a, b, a, c]);
    expect(shuffled).toEqual(ordered);
    expect(ordered!.members.map((m) => m.role)).toEqual(['birth', 'mention', 'decision']);
    expect(ordered!.mentionCount).toBe(3);
  });

  it('成员只增不减：没有新证据的重算不会移除成员', () => {
    const full = fold([input('议题', [birth, mention, decision])]);
    const recompute = mergeStoryline(full, input('议题', [birth]));
    expect(recompute.members).toHaveLength(3);
    expect(recompute.lastActiveAt).toBe(decision.at);
    expect(recompute.mentionCount).toBe(3);
  });

  it('人工命名受保护；自动标签确定（字典序最小的原文）', () => {
    const auto1 = fold([input('B 议题', [birth]), input('A 议题', [mention])])!;
    const auto2 = fold([input('A 议题', [mention]), input('B 议题', [birth])])!;
    expect(auto1.label).toBe('A 议题');
    expect(auto2.label).toBe('A 议题');
    const manual: StorylineState = { ...auto1, label: '人工命名', labelSource: 'manual' };
    const after = mergeStoryline(manual, input('0 最小', [decision]));
    expect(after.label).toBe('人工命名');
    expect(after.labelSource).toBe('manual');
  });

  it('pinned 成员不被替换', () => {
    const pinned: StorylineMember = { sourceKind: 'meeting', sourceId: M1, role: 'birth', decisionId: null,
      at: '2026-12-01T00:00:00.000Z', event: { meeting_id: M1, role: 'birth', note: '人工' }, pinned: true };
    const s = fold([input('议题', [birth])])!;
    const withPin: StorylineState = { ...s, members: [pinned] };
    const after = mergeStoryline(withPin, input('议题', [birth]));
    expect(after.members).toHaveLength(1);
    expect(after.members[0].event).toEqual(pinned.event);
  });

  it('健康状态：旧事件不覆盖新状态；同时刻取更严重的一档', () => {
    const fresh = fold([input('议题', [birth, mention], { healthState: 'alive' })])!;
    const stale = mergeStoryline(fresh, input('议题', [birth], { healthState: 'endangered' }));
    expect(stale.healthState).toBe('alive');
    const tie = mergeStoryline(fresh, input('议题', [birth, mention], { healthState: 'dead' }));
    expect(tie.healthState).toBe('dead');
  });

  it('防碎线：空白、全角与大小写差异归一到同一身份键', () => {
    expect(topicKey('  渠道　定价  Strategy ')).toBe(topicKey('渠道 定价 strategy'));
  });

  it('同义但文字不同的议题不自动合并（语义合并另行评审）', () => {
    expect(topicKey('渠道定价策略')).not.toBe(topicKey('渠道价格策略'));
  });

  it('独立文档不会被并入别的故事线：文档成员只随同一身份键进入', () => {
    const doc: StorylineMember = { sourceKind: 'document', sourceId: 'asset-1', role: 'mention', decisionId: null,
      at: '2026-11-02T00:00:00.000Z', event: { asset_id: 'asset-1' }, pinned: false };
    const s = fold([input('议题', [birth]), input('议题', [], { extraMembers: [doc], lastActiveAt: null })])!;
    expect(s.members.map((m) => m.sourceKind)).toEqual(['meeting', 'document']);
    const other = fold([input('另一议题', [mention])])!;
    expect(other.members.some((m) => m.sourceKind === 'document')).toBe(false);
  });
});

describe('写入职责（ADR-006 P4.4）', () => {
  const srcRoot = join(__dirname, '../../../src');
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(f) ? [p] : [];
    });
  }
  const files = walk(srcRoot);

  it('没有任何代码再写 mn_topic_lineage', () => {
    const offenders = files.filter((f) => /(INSERT\s+INTO|UPDATE)\s+mn_topic_lineage/i.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('只有 content-library/storylines 写 content_storylines 与成员表', () => {
    // src/scripts/ 下的一次性运维脚本（数据修复/回滚）不在模块边界内，排除
    const offenders = files.filter((f) => !f.includes(join('content-library', 'storylines'))
      && !f.includes(join('scripts'))
      && /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+content_storyline/i.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
