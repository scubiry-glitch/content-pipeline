import { expect, it } from 'vitest';
import { storylinePage } from '../../../src/modules/content-library/views/storylinePage.js';

const cards = Array.from({ length: 64 }, (_, i) => ({
  key: String(i), memberCount: i, label: '故事线' + i, topicLabel: i === 4 ? '议题' : null,
  subjectNames: [i === 3 ? '南方' : '北方'], signal: { tier: i < 6 ? 'low' : 'high' },
}));
const page = { offset: 0, limit: 30 };

it('旧客户端保留原顺序，按证据排序时首屏包含全局证据最多的一条', () => {
  expect(storylinePage(cards, page).items).toEqual(cards.slice(0, 30));
  expect(storylinePage(cards, { ...page, order: 'members' }).items[0].key).toBe('63');
  expect(cards[0].key).toBe('0');
});

it('直达键优先且不重复，翻页使用相同顺序', () => {
  const pages = [0, 30, 60].map(offset => storylinePage(cards, { ...page, offset, order: 'members', first: '2' }));
  const keys = pages.flatMap(p => p.items.map(item => item.key));
  expect(keys.slice(0, 2)).toEqual(['2', '63']);
  expect(new Set(keys).size).toBe(64);
  expect(keys).toHaveLength(64);
  expect(pages.map(p => p.total)).toEqual([64, 64, 64]);
});

it('指定直达键不能绕过搜索、信号级别或范围，检索主体与议题跨页有效', () => {
  const args = { ...page, order: 'members' as const, first: '63', tier: 'low' };
  expect(storylinePage(cards, { ...args, q: '南方' }).items).toEqual([cards[3]]);
  expect(storylinePage(cards, { ...args, q: '议题' }).items).toEqual([cards[4]]);
  expect(storylinePage(cards.slice(0, 8), { ...args, q: '故事线63' }).total).toBe(0);
});
