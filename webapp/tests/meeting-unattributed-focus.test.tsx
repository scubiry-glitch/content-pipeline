import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FocusNebula } from '../src/prototype/meeting/VariantThreads';
import { ANALYSIS } from '../src/prototype/meeting/_fixtures';
import { makeMeetingParticipantLookup } from '../src/prototype/meeting/_participantRefs';

type Focus = { who: string | null; themes: string[]; returnsTo: number };
function render(focusMap: Focus[]) {
  const lookup = makeMeetingParticipantLookup([{ id: 'a', name: '甲方' }, { id: 'b', name: '乙方' }], {}, {});
  const lookedUp: string[] = [];
  // C returns null for an unsigned axis entry. The stored A adapter returns an empty string.
  const a = { ...ANALYSIS, focusMap } as typeof ANALYSIS;
  const html = renderToStaticMarkup(<FocusNebula a={a} P={s => { lookedUp.push(s); return lookup(s); }} />);
  return { html, lookedUp };
}
describe('未署名的关注点', () => {
  it('空人物引用的主题保留一次，没有人物头像或虚假的重叠主题', () => {
    const { html, lookedUp } = render([
      { who: null, themes: ['季度预算', '客户服务'], returnsTo: 0 },
      { who: '', themes: ['季度预算'], returnsTo: 0 },
    ]);
    expect(lookedUp).toEqual([]);
    expect(html).toContain('未署名议题');
    expect(html.match(/季度预算/g)).toHaveLength(1);
    expect(html).toContain('客户服务');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('参会人（待确认）');
  });
  it('仅在两个有署名的人都提及同一主题时计入重叠', () => {
    const item = (who: string | null): Focus => ({ who, themes: ['交付'], returnsTo: 2 });
    const one = render([item('a'), item(null)]);
    expect(new Set(one.lookedUp)).toEqual(new Set(['a']));
    expect(one.html).toContain('未署名议题');
    expect(one.html).not.toContain('×2');
    const two = render([item('a'), item('b'), item(null)]);
    expect(new Set(two.lookedUp)).toEqual(new Set(['a', 'b']));
    expect(two.html).toContain('×2');
    expect(two.html).not.toContain('×3');
  });
});
