import { describe, expect, it } from 'vitest';
import {
  ROOTS,
  dedupLatestVersions,
  documentMetadata,
  inferBodyDate,
  isCandidatePath,
  normalizeTitle,
  sanitizeText,
  sourcePath,
  type Candidate,
} from '../../../src/modules/content-library/sources/archive/localIngest.js';

const NOW = new Date('2026-12-10T00:00:00Z');
const cand = (p: string, mtimeMs: number, extra: Partial<Candidate> = {}): Candidate => ({
  domain: '98wiki',
  channel: 'feishu',
  path: p,
  sha: p.padEnd(64, '0').slice(0, 64),
  size: 10,
  mtimeMs,
  ...extra,
});

describe('本机文档抽取：照搬 vm46 archive-ingest 的规则', () => {
  it('候选过滤：只收五种扩展名，跳过辅助文件、索引文件名和跳过目录', () => {
    expect(isCandidatePath('20260630_上海高端租赁市场研究报告.pdf')).toBe(true);
    expect(isCandidatePath('子目录/方案.DOCX')).toBe(true);
    expect(isCandidatePath('图片.png')).toBe(false);
    expect(isCandidatePath('._方案.docx')).toBe(false);
    expect(isCandidatePath('项目/.rsync-tmp/报告.pdf')).toBe(false);
    expect(isCandidatePath('README.md')).toBe(false);
    expect(isCandidatePath('repo/node_modules/a.md')).toBe(false);
    expect(isCandidatePath('_drafts/草稿.md')).toBe(false);
  });

  it('标题去版本后缀：每个标题只去一层', () => {
    // 与 vm46 相同：不带括号的版本词也会去掉，前面的下划线保留
    expect(normalizeTitle('新居住产业基金供应链合作与募集方案_完整合并版')).toBe('新居住产业基金供应链合作与募集方案_');
    expect(normalizeTitle('新居住产业基金方案（完整合并版）')).toBe('新居住产业基金方案');
    expect(normalizeTitle('产品说明手册 v1.0')).toBe('产品说明手册');
    expect(normalizeTitle('报告-副本')).toBe('报告');
  });

  it('去版本：同标题、同文件名日期、同来源只留修改时间最新的一份；不同来源不合并', () => {
    const out = dedupLatestVersions([
      cand('20260725_募集方案（修订版）.docx', 1),
      cand('20260725_募集方案.docx', 3),
      cand('20260725_募集方案 v2.docx', 2),
      cand('20260725_募集方案.docx', 0, { channel: 'projects' }),
    ]);
    expect(out.map((c) => `${c.channel}:${c.path}`).sort()).toEqual(['feishu:20260725_募集方案.docx', 'projects:20260725_募集方案.docx']);
  });

  it('正文日期：取开头第一个合理日期，越界的跳过', () => {
    expect(inferBodyDate('会议时间：2026年11月19日 下午', NOW)).toBe('2026-11-19');
    expect(inferBodyDate('编号 2014-01-01，发布于 2026/7/3', NOW)).toBe('2026-07-03');
    expect(inferBodyDate('没有日期', NOW)).toBeNull();
  });

  it('元数据：文件名日期优先、md 取一级标题、密级关键词看文件名和正文前 1000 字、信号分与 vm46 同口径', () => {
    const md = documentMetadata({ domain: '99wiki', channel: 'feishu', path: '20261121_评分表.md' }, '# 旅居房源分级评分表\n\n结论：内部使用。' + '字'.repeat(3000), NOW);
    expect(md).toMatchObject({ rel: 'feishu/20261121_评分表.md', title: '旅居房源分级评分表', date: '2026-11-21', dateSource: 'filename', reasons: ['内部'], tier: 'high', score: 4.6 });
    const pdf = documentMetadata({ domain: '98wiki', channel: 'projects', path: '江苏银行授信方案.pdf' }, '印发日期 2026.08.04 短文', NOW);
    expect(pdf).toMatchObject({ rel: '98wiki/projects/江苏银行授信方案.pdf', title: '江苏银行授信方案', date: '2026-08-04', dateSource: 'body', subject: '江苏银行', tier: 'low', reasons: [] });
  });

  it('source_path 与 vm46 一致：99wiki 相对 99wiki/，98wiki 带 98wiki/ 前缀', () => {
    expect(sourcePath({ domain: '99wiki', channel: 'wechat', path: 'a/b.md' })).toBe('wechat/a/b.md');
    expect(sourcePath({ domain: '98wiki', channel: 'feishu', path: 'b.pdf' })).toBe('98wiki/feishu/b.pdf');
  });

  it('清洗：去掉 NUL 与控制字符，保留换行和制表符', () => {
    expect(sanitizeText('a\u0000b\u0007c\n\td\u0085')).toBe('a b c\n\td ');
  });
});

it('public-affairs has independent channels and version deduplication', () => {
  expect(ROOTS.filter(r => r.domain === 'public-affairs').map(r => r.channel)).toEqual(['feishu', 'wechat', 'projects']);
  expect(sourcePath({ domain: 'public-affairs', channel: 'feishu', path: '会议.md' })).toBe('public-affairs/feishu/会议.md');
  const items = dedupLatestVersions([cand('20261211_会议.md', 1), cand('20261211_会议.md', 2, { domain: 'public-affairs' })]);
  expect(items).toHaveLength(2);
});
