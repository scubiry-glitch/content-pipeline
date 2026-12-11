import { expect, it } from 'vitest';
import { parseTranscript } from '../../../src/modules/meeting-notes/parse/transcriptParser.js';

it('does not turn structured minutes fields into speakers and keeps their existing paragraph anchors', () => {
  const text = ['# 项目复盘', '会议时间：2026年1月2日', '会议性质：专题复盘',
    '记录来源：现场录音整理', '交付进度：本期完成三项。', '验收口径：按清单核对。',
    '执行安排：下周复核。', '附：材料另存。'].join('\n\n');
  const parsed = parseTranscript(text);
  expect(parsed.participants).toEqual([]);
  expect(parsed.segments.map(s => s.text)).toEqual([
    '# 项目复盘', '2026年1月2日', '专题复盘', '记录来源：现场录音整理',
    '本期完成三项。', '按清单核对。', '下周复核。', '材料另存。',
  ]);
});

it('preserves explicitly listed speakers and timestamped speech inside structured minutes', () => {
  const text = ['会议时间：2026年1月2日', '会议性质：专题复盘', '参会：林宁、何屿',
    '林宁：我负责复核。', '交付进度：本期完成三项。', '何屿：下周确认。',
    '外部嘉宾 00:12\n收到。'].join('\n\n');
  expect(parseTranscript(text).participants.map(p => p.name)).toEqual(['林宁', '何屿', '外部嘉宾']);
});

it('reads the original ASR section separately from the structured summary', () => {
  const text = ['Get达人', '📑 智能总结', '会议时间：2026年1月2日', '会议性质：专题复盘', '交付进度：本期完成三项。',
    '原文', '🟢 说话人1 [00:00:02] 我来复核。', '🟣 说话人2 [00:00:06] 下周确认。'].join('\n\n');
  expect(parseTranscript(text).participants.map(p => p.name)).toEqual(['说话人1', '说话人2']);
});
