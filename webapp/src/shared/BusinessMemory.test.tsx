import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { BusinessMemory } from './BusinessMemory';
import { knowledgeRequest } from '../apps/knowledge/knowledgeApi';
vi.mock('../apps/knowledge/knowledgeApi', () => ({ knowledgeRequest: vi.fn() }));
vi.mock('./LedgerHistory', () => ({ LedgerHistory: () => null }));
it('懒加载，仅核对选中的事项，外发和人工确认进展单独操作，切换会议清空', async () => {
  const read = vi.mocked(knowledgeRequest);
  const data = {
    sourceVersion: 'version',
    canReview: true,
    canRecord: true,
    items: [
      {
        id: 'c',
        sourceId: 'old',
        action: '对账单',
        at: 1,
        via: 'report',
        baseline: [],
        history: [{ meetingId: 'second', turn: 2, quote: '编号红杉五号' }],
        origin: [{ turn: 1, text: '提交对账单', kind: 'source' }],
        current: [{ turn: 3, text: '红杉五号送审' }],
      },
    ],
  };
  read
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({
      data: {
        change: 'progresses',
        origin: { turn: 1, quote: '提交对账单' },
        report: { turn: 3, quote: '红杉五号送审' },
      },
    })
    .mockResolvedValueOnce({ data: { relationId: 'r' } });
  const view = (id: string) => (
    <MemoryRouter>
      <BusinessMemory id={id} scopeId="s" />
    </MemoryRouter>
  );
  const r = create(view('new'));
  const click = async (label: string) =>
    act(async () => {
      await r.root
        .findAllByType('button')
        .find((x) => x.children.join('').includes(label))!
        .props.onClick();
    });
  const content = () => JSON.stringify(r.toJSON());
  expect(read).not.toHaveBeenCalled();
  await click('跨会跟进');
  expect(read.mock.calls[0][0]).toContain('new/business-memory?scopeId=s');
  expect(content()).toContain('编号红杉五号');
  expect(content()).not.toContain('确认记入进展');
  await click('确认发送');
  expect(read.mock.calls[1][3]).toEqual({ confirmed: true, sourceVersion: 'version', commitmentId: 'c' });
  expect(content()).toContain('建议');
  expect(read).toHaveBeenCalledTimes(2);
  await click('确认记入进展');
  expect(read.mock.calls[2][0]).toContain('/progress?scopeId=s');
  expect(read.mock.calls[2][3]).toMatchObject({ turn: 3, quote: '红杉五号送审' });
  expect(content()).toContain('已记入');
  await act(async () => r.update(view('next')));
  expect(content()).not.toContain('编号红杉五号');
});

it('先展示实际发送的竞争任务，对照一次后仅显示建议和原话，不能直接入账', async () => {
  const read = vi.mocked(knowledgeRequest);
  read.mockReset();
  const items = ['原图绘制', '原图校对'].map((action, i) => ({
    id: 'c' + i,
    sourceId: 'm' + i,
    action,
    at: 1,
    via: 'action',
    history: [],
    origin: [],
    current: [],
    baseline: [],
  }));
  const data = {
    sourceVersion: 'new',
    items,
    canReview: true,
    canRecord: true,
    comparison: {
      ids: ['c0', 'c1'],
      turns: [7],
      sources: [1, 2],
      packet: {
        current: ['校对到一半'],
        options: [
          { source: '请绘制原图', detail: '等待初稿' },
          { source: '请校对原图', detail: '纸质稿' },
        ],
      },
    },
  };
  read.mockResolvedValueOnce({ data }).mockResolvedValueOnce({
    data: {
      change: 'progresses',
      commitmentId: 'c1',
      origin: { turn: 2, quote: '请校对原图' },
      report: { turn: 7, quote: '校对到一半' },
    },
  });
  const r = create(
    <MemoryRouter>
      <BusinessMemory id="new" />
    </MemoryRouter>,
  );
  const click = async (label: string) =>
    act(async () => {
      await r.root
        .findAllByType('button')
        .find((x) => x.children.join('').includes(label))!
        .props.onClick();
    });
  await click('跨会跟进');
  expect(JSON.stringify(r.toJSON())).toContain('等待初稿');
  expect(read).toHaveBeenCalledTimes(1);
  await click('确认发送并比较');
  expect(read.mock.calls[1][3]).toEqual({ sourceVersion: 'new', compare: true, confirmed: true });
  expect(JSON.stringify(r.toJSON())).toContain('建议关联');
  expect(JSON.stringify(r.toJSON())).not.toContain('确认记入进展');
});
it('按时间展示来源与直接汇报，项目证据只跳回原会', async () => {
  const read = vi.mocked(knowledgeRequest);
  read.mockReset();
  read.mockResolvedValueOnce({
    data: {
      projects: [{ name: '北区工程', sourceId: 'old', turn: 2 }],
      items: [
        {
          id: 'a',
          sourceId: 'old',
          at: 1,
          action: '提交灯光图纸',
          via: 'context',
          current: [],
          origin: [],
          baseline: [],
          history: [{ at: 3, meetingId: 'middle', turn: 4, quote: '已交付第一批', relocated: true }],
          context: [{ kind: 'storyline', at: 2, meetingId: 'earlier', turn: 1, quote: '下周再讨论设计' }],
          omittedReports: 2,
        },
      ],
    },
  });
  const r = create(
    <MemoryRouter>
      <BusinessMemory id="new" />
    </MemoryRouter>,
  );
  await act(async () => {
    await r.root.findByType('button').props.onClick();
  });
  const out = JSON.stringify(r.toJSON());
  expect(out).toContain('北区工程');
  expect(out).toContain('同线其他事项');
  expect(out).toContain('引文已重新定位');
  expect(out).toContain('有此前汇报');
  expect(out.indexOf('下周再讨论设计')).toBeLessThan(out.indexOf('已交付第一批'));
  expect(out).not.toContain('确认记入进展');
  expect(read).toHaveBeenCalledTimes(1);
});
