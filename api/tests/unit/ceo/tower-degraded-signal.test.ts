/**
 * G-T2：查询失败不得显示成「一切正常」。
 * 现状两处伪信号：listBlockers 抛错被吞成 `{ items: [] }`，前端渲染成「当前无超期卡点，承诺均在掌控中」；
 * computeResponsibilityClarity 空窗口与查询失败都返回 1，页头显示 100%。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computeResponsibilityClarity } from '../../../src/modules/ceo/rooms/tower/aggregator.js';
import { getTowerDashboard, listBlockers } from '../../../src/modules/ceo/rooms/tower/service.js';

const WS = '11111111-1111-1111-1111-111111111111';
const VIEW_MISSING = 'relation "v_commitment_ledger" does not exist';

const deps = (handler: (sql: string) => Array<Record<string, unknown>>) =>
  ({ db: { query: async (sql: string) => ({ rows: handler(sql) }) } }) as any;

/** 所有查询都抛错：模拟视图缺失 / 连接断掉 */
const brokenDeps = {
  db: {
    query: async () => {
      throw new Error(VIEW_MISSING);
    },
  },
} as any;

describe('listBlockers 的失败态', () => {
  it('查询失败返回 degraded=true，不是空列表冒充「无卡点」', async () => {
    const res = await listBlockers(brokenDeps, WS);
    expect(res.items).toEqual([]);
    expect(res.degraded).toBe(true);
  });

  it('查询成功返回 degraded=false', async () => {
    const res = await listBlockers(deps(() => []), WS);
    expect(res.items).toEqual([]);
    expect(res.degraded).toBe(false);
  });
});

describe('computeResponsibilityClarity 的缺失态', () => {
  it('查询失败返回 null，不再假 1.0 满分', async () => {
    expect(await computeResponsibilityClarity(brokenDeps, WS)).toBeNull();
  });

  it('窗口内无活跃承诺返回 null，而不是 100%', async () => {
    const res = await computeResponsibilityClarity(deps(() => [{ clear_n: 0, total: 0 }]), WS);
    expect(res).toBeNull();
  });

  it('有数据时按比例计算', async () => {
    const res = await computeResponsibilityClarity(deps(() => [{ clear_n: 3, total: 4 }]), WS);
    expect(res).toBe(0.75);
  });
});

describe('getTowerDashboard 透传降级信号', () => {
  it('视图缺失时明确标降级，页头不显示 0% / 100%', async () => {
    const res = await getTowerDashboard(brokenDeps, WS);
    expect(res.blockersDegraded).toBe(true);
    expect(res.responsibilityClarity).toBeNull();
    expect(res.metric.value).toBe('—');
  });

  it('正常时 blockersDegraded=false 且清晰度为数值', async () => {
    const res = await getTowerDashboard(
      deps((sql) => (/clear_n/.test(sql) ? [{ clear_n: 1, total: 1 }] : [{ state: 'on_track', n: 1 }])),
      WS,
    );
    expect(res.blockersDegraded).toBe(false);
    expect(res.responsibilityClarity).toBe(1);
    expect(res.metric.value).toBe('100%');
  });
});

describe('前端区分「没有承诺」与「查不到承诺」', () => {
  // G-T4 把卡点面板并入了承诺看板，降级提示随之从 Tower/index.tsx 挪到 CommitmentKanban.tsx
  it('承诺看板读到 source="empty" 时显示查询失败，而不是四列皆空', () => {
    const src = readFileSync(
      join(resolve(dirname(fileURLToPath(import.meta.url)), '../../../..'), 'webapp/src/apps/ceo/rooms/Tower/CommitmentKanban.tsx'),
      'utf8',
    );
    expect(src).toContain("d?.source === 'empty'");
    expect(src).toContain('承诺看板查询失败');
  });
});