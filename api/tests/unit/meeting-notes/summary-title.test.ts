import { describe, expect, it } from 'vitest';
import {
  composeTitle,
  pickTitleDate,
  isGenericExportTitle,
  needsTopicTitle,
  titleVariant,
  parseTopicTitles,
  summaryDigest,
} from '../../../src/modules/meeting-notes/titles/summaryTitle.js';

describe('needsTopicTitle', () => {
  it('带导入指纹的录音文件仍需主题标题，并保留日期及材料版本', () => {
    for (const hash of ['abcdef1234567890', 'a'.repeat(64)]) {
      const filename = `${hash}-20261211135543-海湾旅居上线评审_4-06-录音室-逐字稿文本-1.md`;
      expect(needsTopicTitle(filename)).toBe(true);
      expect(isGenericExportTitle(filename)).toBe(true);
      expect(titleVariant(filename)).toBe('（逐字稿）');
      expect(pickTitleDate({ title: filename })).toBe('2026-12-11');
    }
    expect(needsTopicTitle('abcdef1234567890-20260904_合作模式修订_v7.md')).toBe(true);
    expect(needsTopicTitle('2026-12-11 海湾旅居上线评审（逐字稿）')).toBe(false);
    expect(needsTopicTitle('ABCDEF 项目上线评审')).toBe(false);
  });
  it('识别只写发言人和文稿类型的标题，保留整理版及副本号', () => {
    const filename = '261009David总结发言（整理版）(1).md';
    expect(needsTopicTitle(filename)).toBe(true);
    expect(needsTopicTitle('David 的 Q3述职会总结发言（整理版）', { people: ['David'] })).toBe(true);
    expect(titleVariant(filename)).toBe('（整理版·1）');
    expect(pickTitleDate({ title: filename })).toBe('2026-10-09');
    expect(pickTitleDate({ title: '261009政府债券定价' })).toBeNull();
    expect(titleVariant('政府客户拓展与团队分工（整理版·1）')).toBe('（整理版·1）');
    expect(needsTopicTitle('David 关于政府客户拓展的总结发言（整理版）', { people: ['David'] })).toBe(false);
  });
  it('仅记录接待双方的导出标题需要补议题，写明业务内容的标题可保留', () => {
    const exported = '逐字稿_20260821_董事长接待文旅厅_整理版.md';
    expect(needsTopicTitle(exported)).toBe(true);
    expect(titleVariant(exported)).toBe('（逐字稿·整理版）');
    expect(needsTopicTitle('董事长接待省文旅厅领导交流')).toBe(true);
    expect(needsTopicTitle('董事长接待文旅厅：演唱会票根与入境游')).toBe(false);
    expect(needsTopicTitle('入境游客接待能力提升')).toBe(false);
  });
  it('通用会议名（快速会议 / 预定的会议 / 个人会议室 / 录音 / 空）需要起名；具体标题不动', () => {
    const getExport = '20260701_卡产品交流会_全文转写_Get笔记.docx';
    expect(needsTopicTitle(getExport)).toBe(true);
    expect(titleVariant(getExport)).toBe('（转写原文版）');
    expect(needsTopicTitle('2026-07-01 附属卡权益识别与商城开放方案（转写原文版）')).toBe(false);
    expect(needsTopicTitle('20261125153919-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1')).toBe(true);
    expect(needsTopicTitle('2026-11-26 赵一濛(千丈松)的快速会议-逐字稿文本-1')).toBe(true);
    expect(needsTopicTitle('20260909155623-赵一濛(千丈松)预定的会议-逐字稿文本-1')).toBe(true);
    expect(needsTopicTitle('20261022142825-803-乘风破浪的个人会议室-逐字稿文本-1')).toBe(true);
    expect(needsTopicTitle('20261125153916-20261125录音文件-逐字稿文本-1')).toBe(true);
    expect(needsTopicTitle('meeting_clean')).toBe(true);
    expect(needsTopicTitle('20260828_智见项目进度会_会议纪要')).toBe(true);
    expect(needsTopicTitle('261117候鸟项目例会纪要逐字稿(1)')).toBe(true);
    expect(titleVariant('261117候鸟项目例会纪要逐字稿(1).docx')).toBe('（纪要逐字稿·1）');
    expect(needsTopicTitle('20260724_候鸟项目例会纪要')).toBe(true);
    expect(titleVariant('20260724_候鸟项目例会纪要')).toBe('（纪要）');
    expect(needsTopicTitle('住房租赁定价项目例会')).toBe(false);
    expect(needsTopicTitle('住房租赁定价项目进度会')).toBe(false);
    expect(needsTopicTitle('智见项目进度会：贵阳打样')).toBe(false);
    expect(needsTopicTitle('20261113105921-转写_贵阳旅居例会-逐字稿文本-1')).toBe(true);
    expect(needsTopicTitle('2026-11-26 贵阳旅居产品内容规划与一月上线讨论-会议纪要')).toBe(false);
  });
});

describe('summaryDigest', () => {
  it('取结论 + 前几条行动项，截断；没有结论返回空', () => {
    const d = summaryDigest({ decision: '会议明确只做15天以上中长期旅居。', actionItems: [{ what: '12月31日前签上海合同' }, { what: 'B' }, { what: 'C' }, { what: 'D' }] });
    expect(d).toContain('只做15天以上中长期旅居');
    expect(d).toContain('12月31日前签上海合同');
    expect(d).not.toContain('D');
    expect(summaryDigest({})).toBe('');
    expect(summaryDigest({ decision: '（本次会议未抽取出明确决议）' })).toBe('');
    expect(summaryDigest(null)).toBe('');
  });
});

describe('parseTopicTitles', () => {
  it('只收合法 id、6–24 字、去掉日期 / 引号 / 句号', () => {
    const raw = '```json\n{"titles":[{"id":"a","title":"「旅居定位：只做15天以上中长期」。"},{"id":"b","title":"2026-11-25 商机定价"},{"id":"x","title":"幻觉会议的标题很长"},{"id":"c","title":"短"},{"id":"d","title":"这是一个非常非常非常非常非常非常非常非常长的标题超过二十四字"}]}\n```';
    expect(parseTopicTitles(raw, ['a', 'b', 'c', 'd'])).toEqual({
      a: '旅居定位：只做15天以上中长期',
    });
  });

  it('过长的标题在 24 字内最后一个逗号处截断；截不短就丢弃', () => {
    const raw = JSON.stringify({ titles: [
      { id: 'a', title: '旅居定位：只做15天以上中长期住宿供给，不做间夜日租，与OTA错位竞争' },
      { id: 'b', title: '这是一个没有任何标点而且非常非常非常非常非常长的会议主题标题' },
    ] });
    expect(parseTopicTitles(raw, ['a', 'b'])).toEqual({ a: '旅居定位：只做15天以上中长期住宿供给' });
  });

  it('坏 JSON 返回空对象', () => {
    expect(parseTopicTitles('oops', ['a'])).toEqual({});
  });
});

describe('composeTitle', () => {
  it('「YYYY-MM-DD 主题」，日期按悉尼', () => {
    expect(composeTitle('2026-11-24T13:00:00Z', '旅居定位')).toBe('2026-11-25 旅居定位');
    expect(composeTitle('2026-07-15', '旅居定位')).toBe('2026-07-15 旅居定位');
    expect(composeTitle(null, '旅居定位')).toBe('旅居定位');
  });
});

describe('pickTitleDate', () => {
  it('原标题日期 > 文件名日期 > occurred_at > 视图日期（导入日常常不是开会日）', () => {
    expect(pickTitleDate({ title: '2026-07-15 meeting beike_participant_val', meetingDate: '2026-07-20T00:00:00Z' })).toBe('2026-07-15');
    expect(pickTitleDate({ title: '20261125153919-转写_赵一濛(千丈松)的快速会议', meetingDate: '2026-12-01T00:00:00Z' })).toBe('2026-11-25');
    expect(pickTitleDate({ title: '智能纪要：微信录音 语音通话_20261124190350 2026年11月24日' })).toBe('2026-11-24');
    expect(pickTitleDate({ title: 'meeting_jsyh_part1', filename: '20260518_江苏银行.md', meetingDate: '2026-05-18T00:00:00Z' })).toBe('2026-05-18');
    expect(pickTitleDate({ title: '赵一濛(千丈松)的快速会议', occurredAt: '2026-11-13', meetingDate: '2026-12-06T00:00:00Z' })).toBe('2026-11-13');
    expect(pickTitleDate({ title: 'meeting raw', meetingDate: '2026-07-19T14:30:00Z' })).toBe('2026-07-20');
    expect(pickTitleDate({ title: '805-洽谈室2的个人会议室' })).toBeNull();
  });
});
