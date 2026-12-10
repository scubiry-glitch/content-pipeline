/**
 * G-T3：截断必须可见。
 * 现状：`listCommitmentsByStatus` LIMIT 120，Kanban 每列只渲染 8 张，但 UI 只显示「本列条数」，
 * 看不出「还有多少没显示」——用户以为看到的是全部。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getTowerDashboard, listBlockers, listCommitmentsByStatus } from '../../../src/modules/ceo/rooms/tower/service.js';

const WS = '11111111-1111-1111-1111-111111111111';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const deps = (handler: (sql: string) => Array<Record<string, unknown>>) =>
  ({ db: { query: async (sql: string) => ({ rows: handler(sql) }) } }) as any;

const row = (i: number, total: number) => ({
  id: `id-${i}`,
  what: `承诺 ${i}`,
  state: 'on_track',
  window_total: total,
});

describe('listCommitmentsByStatus 的截断信息', () => {
  it('total 来自窗口 COUNT(*) OVER ()，不是返回行数', async () => {
    const res = await listCommitmentsByStatus(deps(() => [row(1, 250), row(2, 250)]), WS, {});
    expect(res.items).toHaveLength(2);
    expect(res.total).toBe(250);
    expect(res.truncated).toBe(true);
  });

  it('未截断时 total 等于行数、truncated=false', async () => {
    const res = await listCommitmentsByStatus(deps(() => [row(1, 1)]), WS, {});
    expect(res.total).toBe(1);
    expect(res.truncated).toBe(false);
  });

  it('查询失败时 total=0 且 source=empty（不冒充「共 0 条」）', async () => {
    const broken = {
      db: {
        query: async () => {
          throw new Error('boom');
        },
      },
    } as any;
    const res = await listCommitmentsByStatus(broken, WS, {});
    expect(res.items).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.source).toBe('empty');
  });

  it('主查询用窗口函数取总数，不额外发第二条 COUNT', () => {
    const src = readFileSync(join(REPO, 'api/src/modules/ceo/rooms/tower/service.ts'), 'utf8');
    expect(src).toContain('COUNT(*) OVER ()');
  });
});

describe('卡点雷达的截断信息', () => {
  it('listBlockers 返回 LIMIT 前的总数', async () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ id: `b${i}`, what: 'x', days_late: 20, window_total: 23 }));
    const res = await listBlockers(deps(() => rows), WS);
    expect(res.items).toHaveLength(8);
    expect(res.total).toBe(23);
  });

  it('dashboard 透传 blockerTotal（首屏只列 5 条）', async () => {
    const res = await getTowerDashboard(
      deps((sql) => {
        if (/clear_n/.test(sql)) return [{ clear_n: 1, total: 1 }];
        if (/days_late/.test(sql)) return Array.from({ length: 8 }, () => ({ id: 'b', what: 'x', window_total: 23 }));
        return [];
      }),
      WS,
    );
    expect(res.topBlockers).toHaveLength(5);
    expect(res.blockerTotal).toBe(23);
  });
});

describe('Kanban 把截断显示出来', () => {
  const kanban = () =>
    readFileSync(join(REPO, 'webapp/src/apps/ceo/rooms/Tower/CommitmentKanban.tsx'), 'utf8');

  it('列头显示「显示数 / 总数」，而不是只显示总数', () => {
    const src = kanban();
    expect(src).toContain('col.cards.length');
    expect(src).toMatch(/col\.cards\.length[\s\S]{0,120}col\.count/);
  });

  it('整体被 LIMIT 截断时说明「仅最新 N 条，共 M」', () => {
    const src = kanban();
    expect(src).toContain('仅最新');
    expect(src).toContain('truncated');
  });
});