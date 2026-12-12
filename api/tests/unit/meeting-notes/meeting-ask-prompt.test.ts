import { describe, expect, it } from 'vitest';
import { buildAskPrompt, formatTranscript, parseRespondent, type AskMeetingBase } from '../../../src/modules/meeting-notes/ask/askPrompt.js';

const base: AskMeetingBase = {
  id: 'm1', title: '代发业务汇报', date: '2026-12-09',
  turns: [
    { n: 1, speaker: '说话人1', text: '先说权责。' },
    { n: 2, speaker: '说话人4', text: '饭卡场景成本算不下来。' },
  ],
  speakerNames: { 说话人4: '网金条线汇报人' },
  analysisDigest: '结论：先做试点',
};

describe('meeting ask prompt', () => {
  it('原文带段号和展示名，放在 system，且与回答者无关', () => {
    const a = buildAskPrompt({ base, persona: { kind: 'meeting', name: '本会', brief: '' }, question: '结论是什么？' });
    const b = buildAskPrompt({ base, persona: { kind: 'participant', name: '网金条线汇报人', brief: '', rawLabel: '说话人4' }, question: '你怎么看？' });
    expect(a.system).toContain('#T2 说话人4（网金条线汇报人）：饭卡场景成本算不下来。');
    expect(a.system).toBe(b.system);
    expect(b.stdin).toContain('【模拟】');
    expect(b.stdin).toContain('「说话人4」');
    expect(a.stdin).not.toContain('模拟');
  });

  it('聚焦段引用指定原文，历史截到最近若干条', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `h${i}` }));
    const r = buildAskPrompt({
      base, persona: { kind: 'meeting', name: '本会', brief: '' }, question: 'Q',
      focus: { kind: 'transcript', title: '这段话', turns: [2, 99] }, history,
    });
    expect(r.stdin).toContain('相关原文：\n#T2 说话人4：饭卡场景成本算不下来。');
    expect(r.stdin).not.toContain('h7\n');
    expect(r.stdin).toContain('h19');
    expect(r.stdin.trim().endsWith('Q')).toBe(true);
  });

  it('原文超长时截断并说明', () => {
    expect(formatTranscript(base, 20)).toContain('省略');
  });

  it('解析回答者', () => {
    expect(parseRespondent({ kind: 'participant', id: '说话人4' })).toEqual({ kind: 'participant', id: '说话人4' });
    expect(parseRespondent({ kind: 'expert' })).toBeNull();
    expect(parseRespondent({ kind: 'x' })).toBeNull();
  });
});
