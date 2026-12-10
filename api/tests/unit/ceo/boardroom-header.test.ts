/**
 * G-B5：董事会厅页头瘦身（P1-4）。
 *
 * 页头只显示一个「前瞻占比」徽标，却调 /dashboard 全量：状态计数、董事分组、
 * 承诺聚合、范围回显四组查询白算。更糟的是查询失败时 forwardPct 直接冒泡，
 * 页头静默不显示——用户分不清「没有简报」和「查不到」。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { getBoardroomHeader } from '../../../src/modules/ceo/rooms/boardroom/header.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

function briefRow(future = 2, total = 8) {
  const toc = [
    { section: '回顾', page_range: `p.1-${total - future}`, future_tagged: false },
    { section: '前瞻', page_range: `p.${total - future + 1}-${total}`, future_tagged: true },
  ];
  return { toc, page_count: total };
}

describe('G-B5 · 页头只算 metric', () => {
  it('只发一条查询（不再顺带算计数/分组/承诺/范围回显）', async () => {
    const query = vi.fn(async () => ({ rows: [briefRow()] }));
    await getBoardroomHeader({ db: { query } } as any, WS, undefined);
    expect(query).toHaveBeenCalledTimes(1);
    expect(String(query.mock.calls[0][0])).toContain('FROM ceo_briefs');
  });

  it('有简报：state ok + 百分比', async () => {
    const query = vi.fn(async () => ({ rows: [briefRow(2, 8)] }));
    const h = await getBoardroomHeader({ db: { query } } as any, WS, undefined);
    expect(h.state).toBe('ok');
    expect(h.metric.value).toBe('25%');
    expect(h.metric.label).toBe('前瞻占比');
  });

  it('没有简报：state empty，不是「查不到」', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const h = await getBoardroomHeader({ db: { query } } as any, WS, undefined);
    expect(h.state).toBe('empty');
    expect(h.metric.value).toBe('—');
    expect(h.metric.delta).toMatch(/暂无|无简报/);
  });

  it('查询失败：state failed 且不抛，value 为 —', async () => {
    const query = vi.fn(async () => {
      throw new Error('pg down');
    });
    const h = await getBoardroomHeader({ db: { query } } as any, WS, undefined);
    expect(h.state).toBe('failed');
    expect(h.metric.value).toBe('—');
    expect(h.error).toMatch(/pg down/);
  });

  it('多选范围照旧按 ANY 传下去', async () => {
    const query = vi.fn(async () => ({ rows: [briefRow(2, 8)] }));
    await getBoardroomHeader({ db: { query } } as any, WS, ['s1', 's2']);
    expect(query.mock.calls[0][1]).toEqual([['s1', 's2'], WS]);
  });
});

describe('G-B5 · 接线', () => {
  it('路由提供 GET /header，dashboard 保留', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/router.ts');
    expect(src).toMatch(/fastify\.get\('\/header'/);
    expect(src).toMatch(/fastify\.get\('\/dashboard'/);
  });

  it('前端页头改用 /header，并显式区分查不到与空', () => {
    const src = read('webapp/src/apps/ceo/rooms/Boardroom/index.tsx');
    expect(src).toContain('/api/v1/ceo/boardroom/header');
    expect(src).not.toContain('/api/v1/ceo/boardroom/dashboard');
    expect(src).toMatch(/failed/);
  });
});