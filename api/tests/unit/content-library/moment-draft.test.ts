import { describe, expect, it } from 'vitest';
import { draftMoment } from '../../../src/modules/content-library/moments/draft.js';

const passage = (text: string, turn: number | null = null) => ({ text, turn });

describe('时刻只摘录当前来源的完整句子', () => {
  it.each([
    ['glimmer', '下午三点，光刚好落在长桌中央。'],
    ['letter', '两周后，记得回来看看这根树枝。'],
    ['echo', '先看孩子愿不愿意来第二次，再去租第二间教室。'],
    ['highlight', '下轮再加一场周六上午的共读。我们把最后二十分钟留给孩子和家长交流。'],
  ])('%s 以原句为据，原话与编辑短笺分栏', (kind,text) => {
    const d = draftMoment([passage('下一个议题开始。',1), passage(text, 28)]);
    expect(d).toMatchObject({kind, turn: 28});
    expect(text).toContain(d!.quote);
    expect(d!.body).not.toContain(d!.quote);
    expect(d!.body.length).toBeLessThanOrEqual(68);
  });
  it('文档保留原文标点，优先选能感知变化的具体细节', () => {
    const text = '这是本周三的例会纪要。大家翻过一页。窗外的光刚好落在长桌中央。';
    expect(draftMoment([passage(text)])).toMatchObject({
      kind: 'glimmer', quote:'窗外的光刚好落在长桌中央。', turn:null,
    });
  });
  it('保留决议现场的时间分配，短笺不凭空编造上下文', () => {
    const d = draftMoment([passage('我们把最后二十分钟留给孩子和家长交流。', 12)]);
    expect(d?.body).toContain('二十分钟');
    expect(d?.body).not.toContain('十分钟后');
  });
  it('不把未兑现的愿望写成成果，没有可靠信号时允许略过', () => {
    for(const s of ['', '请查收例会附件和相关议程。','我们还没有完成这一季度的计划。','https://example.test/完成了项目', '已完成。', '已完成'+'字'.repeat(150)+'。']) {
      expect(draftMoment([passage(s)])).toBeNull();
    }
    expect(draftMoment([])).toBeNull();
  });
});
