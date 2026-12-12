import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RelationReview } from '../src/prototype/meeting/RelationReview';
import { relationReviewApi } from '../src/api/relationReview';
import { qcScoreChange } from '../src/apps/knowledge/KnowledgeCharts';
import { RunsStatusView } from '../src/apps/knowledge/KnowledgeOpsViews';
import { renderToStaticMarkup } from 'react-dom/server';

const id = '11111111-1111-4111-8111-111111111111';
let tree: ReturnType<typeof create>;
afterEach(() => { if (tree) act(() => tree.unmount()); vi.restoreAllMocks(); });

describe('会议关系复核限定范围', () => {
  async function visit(query: string) {
    const list = vi.spyOn(relationReviewApi, 'list').mockResolvedValue({ items: [] });
    await act(async () => {
      tree = create(<MemoryRouter initialEntries={['/meeting/review/relations' + query]}><RelationReview /></MemoryRouter>);
    });
    return list;
  }

  it('只请求链接指定的会议，用户明确切到全部后才扩大范围', async () => {
    const list = await visit('?meetingId=' + id);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]).toMatchObject({ meetingId: id });
    await act(async () => tree.root.findByProps({ 'aria-label': '查看全部会议的关系' }).props.onClick());
    expect(list.mock.calls.at(-1)?.[0]?.meetingId).toBeUndefined();
  });

  it.each(['?meetingId=broken', '?meetingId=', '?meetingId='+id+'&meetingId='+id])('无效参数不得查询全库 %s', async query => {
    const list = await visit(query);
    expect(list).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).toContain('会议链接无效');
  });
});
describe('KB 运行指标', () => {
  it.each([[1, '+1 分'], [-1, '-1 分'], [0, '持平'], [null, '—'], [0.25, '+0.25 分']] as const)('分差 %s 使用分数', (v, label) => {
    expect(qcScoreChange(v)).toBe(label);
  });
  it('达到查询上限时只报下界，读取失败的指标与真实零区分', () => {
    const html = renderToStaticMarkup(<RunsStatusView latestQc={null} failureCount={100} resplitCount={null} reviewCount={0} />);
    expect(html).toContain('至少 100');
    expect(html).toContain('>—<');
    expect(html).toContain('>0<');
  });
});
