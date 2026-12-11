// ADR-006 P6.10a：董事会读知识库材料的取数规则
import { describe, it, expect, vi } from 'vitest';
import {
  buildBoardroomFeed,
  classifyBoardroomDoc,
  boardroomFamilyKey,
  getBoardroomDocumentFeed,
} from '../../../src/modules/content-library/index.js';

const enr = (what: string, claims: Array<[string, string]> = []) => ({
  fiveW2H: { who: '姜行长', what, when: '12 月', howMuch: '无', why: 'x', how: 'y', where: 'z' },
  factCheck: { claims: claims.map(([claim, status]) => ({ claim, status, evidence: '…' })) },
});
const row = (id: string, title: string, date: string, extra: Record<string, unknown> = {}, created = '2026-12-10T00:00:00Z') => ({
  id, title, created_at: created,
  archive: { documentDate: date, signalTier: 'high', sha256: `sha-${id}`, enrichment: enr(`${title} 的要点`), ...extra },
});

describe('P6.10a classifyBoardroomDoc', () => {
  it('按标题分类：会议记录 > 进展 > 外部 > 口径', () => {
    expect(classifyBoardroomDoc('商务厅×江苏银行合作会议纪要 清洗版含待办')).toBe('meeting');
    expect(classifyBoardroomDoc('商务厅拜访督办清单 按处室归类')).toBe('progress');
    expect(classifyBoardroomDoc('平安银行信用卡新闻汇总 summary v2.1')).toBe('external');
    expect(classifyBoardroomDoc('消费金融行业研究报告')).toBe('external');
    expect(classifyBoardroomDoc('信用卡服务代发客户 五部门研究会发言提纲')).toBe('said');
    expect(classifyBoardroomDoc('代发客群经营 领导汇报 v4九页版 高清')).toBe('said');
    expect(classifyBoardroomDoc('99wiki深度学习选题 研究漏斗')).toBeNull();
  });
});

describe('P6.10a boardroomFamilyKey', () => {
  it('同一份汇报的不同版本归为一族', () => {
    const k = boardroomFamilyKey('信用卡业务发展汇报');
    expect(boardroomFamilyKey('信用卡业务发展汇报 行领导版 6页版')).toBe(k);
    expect(boardroomFamilyKey('信用卡业务发展汇报 行领导版 一页版')).toBe(k);
    expect(boardroomFamilyKey('信用卡业务发展汇报5')).toBe(k);
    expect(boardroomFamilyKey('收 20261208 零售信贷部汇报修订稿2 一一版')).toBe(boardroomFamilyKey('零售信贷部汇报'));
    expect(boardroomFamilyKey('代发客群经营 领导汇报 v4九页版 高清')).not.toBe(k);
    const news = boardroomFamilyKey('平安银行信用卡新闻汇总');
    expect(boardroomFamilyKey('平安银行信用卡新闻汇总 扩编版v3.1')).toBe(news);
    expect(boardroomFamilyKey('20261209_平安银行信用卡新闻汇总_扩编版v3_summary.pptx 文字版底稿')).toBe(news);
    expect(boardroomFamilyKey('平安银行信用卡新闻汇总（扩编版 2026-12）')).toBe(news);
    expect(boardroomFamilyKey('平安银行信用卡新闻汇总-扩编版 Word')).toBe(news);
  });
});

describe('P6.10a buildBoardroomFeed', () => {
  it('窗口、排除、版本合并、上限与事实核查过滤', () => {
    const rows = [
      row('a1', '信用卡业务发展汇报 行领导版 一页版', '2026-10-09', {}, '2026-12-10T01:00:00Z'),
      row('a2', '信用卡业务发展汇报 行领导版 6页版', '2026-10-09', {}, '2026-12-10T02:00:00Z'),
      row('a3', '信用卡服务代发客户 五部门研究会发言提纲', '2026-12-08', {
        enrichment: enr('五部门研究会', [['代发客户 3 万户', '原文有据'], ['渗透率 30%', '存疑']]),
      }),
      row('a4', '商务厅拜访督办清单 按处室归类', '2026-12-10'),
      row('a5', '江苏银行拜访省商务厅会议纪要 正式版', '2026-12-10'),
      row('a6', '平安银行信用卡新闻汇总', '2026-12-09'),
      row('a7', '年中工作汇报', '2026-08-01'),                       // 窗口外
      row('a8', '个人年度总结', '2026-12-01', { category: 'personal' }),
      row('a9', '低信号工作汇报', '2026-12-01', { signalTier: 'low' }),
      row('a10', '研究漏斗', '2026-12-01'),                          // 无法分类
    ];
    const feed = buildBoardroomFeed(rows as any, { sinceDate: '2026-09-12' });
    expect(feed.said.map((d) => d.assetId)).toEqual(['a3', 'a2']);
    expect(feed.progress.map((d) => d.assetId)).toEqual(['a4']);
    expect(feed.external.map((d) => d.assetId)).toEqual(['a6']);
    expect(feed.stats).toMatchObject({ scanned: 10, meetingRecords: 1, unclassified: 1, collapsedVersions: 1 });
    const a3 = feed.said[0];
    expect(a3.claims).toEqual(['代发客户 3 万户']);
    expect(a3.who).toBe('姜行长');
    expect(a3.sha256).toBe('sha-a3');
    expect(a3.documentDate).toBe('2026-12-08');
  });

  it('每类按日期倒序截断到上限', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`s${i}`, `第${i}季度经营规划方案${String.fromCharCode(65 + i)}`, `2026-11-${String(10 + i).padStart(2, '0')}`));
    const feed = buildBoardroomFeed(rows as any, { sinceDate: '2026-09-01' });
    expect(feed.said).toHaveLength(8);
    expect(feed.said[0].documentDate).toBe('2026-11-21');
  });

  it('同一天同一类最多 2 份', () => {
    const rows = ['甲方案', '乙汇报', '丙提纲', '丁讲话'].map((t, i) => row(`d${i}`, t, '2026-12-08', {}, `2026-12-10T0${i}:00:00Z`));
    const feed = buildBoardroomFeed(rows as any, { sinceDate: '2026-09-01' });
    expect(feed.said.map((d) => d.assetId)).toEqual(['d3', 'd2']);
    expect(feed.stats.sameDayCapped).toBe(2);
  });
});

describe('P6.10a getBoardroomDocumentFeed', () => {
  it('严格按本工作区查，按天数算起始日期', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await getBoardroomDocumentFeed({ query } as any, 'ws-1', { days: 90, now: new Date('2026-12-11T00:00:00Z') });
    const [sql, params] = query.mock.calls[0] as unknown as [string, any[]];
    expect(sql).toContain('a.workspace_id = $1::uuid');
    expect(sql).not.toMatch(/is_shared/);
    expect(params).toEqual(['ws-1', '2026-09-12']);
  });
});
