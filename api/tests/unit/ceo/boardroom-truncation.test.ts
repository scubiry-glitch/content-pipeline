/**
 * G-B2：Boardroom 五处 LIMIT 不告知截断（P1-5）。
 * 关切 80 / 简报 30 / 承诺 50 / 反方演练 20 / hero 董事 5 条，
 * 界面一律当成全量显示。这里锁定每处都返回真实总数，前端显示「显示 N / 共 M」。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  getBoardroomDashboard,
  listBriefs,
  listConcerns,
  listPromises,
  listRebuttals,
} from '../../../src/modules/ceo/rooms/boardroom/service.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

type Responder = (sql: string, params: unknown[]) => { rows: any[]; rowCount?: number } | undefined;

function makeDeps(respond: Responder = () => undefined) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return respond(sql, params) ?? { rows: [], rowCount: 0 };
  });
  return { deps: { db: { query }, llm: { isAvailable: () => false } } as any, calls };
}

describe('G-B2 · 列表查询告知真实总数', () => {
  it('关切列表：total 来自窗口计数，不是 items.length', async () => {
    const { deps, calls } = makeDeps((sql) => {
      if (sql.includes('FROM ceo_director_concerns c') && sql.includes('LIMIT')) {
        return { rows: [{ id: 'c1', topic: 'a', window_total: 137 }] };
      }
      return { rows: [] };
    });
    const r = await listConcerns(deps, WS, {});
    expect(r.total).toBe(137);
    expect(r.truncated).toBe(true);
    expect(calls.some((c) => /COUNT\(\*\) OVER \(\)/i.test(c.sql))).toBe(true);
  });

  it('简报列表：返回 total 与 truncated', async () => {
    const { deps } = makeDeps((sql) =>
      sql.includes('FROM ceo_briefs') && sql.includes('LIMIT') ? { rows: [{ id: 'b1', window_total: 44 }] } : undefined,
    );
    const r = await listBriefs(deps, WS, {});
    expect(r.total).toBe(44);
    expect(r.truncated).toBe(true);
  });

  it('承诺列表：返回 total 与 truncated', async () => {
    const { deps } = makeDeps((sql) =>
      sql.includes('v_commitment_ledger') ? { rows: [{ id: 'p1', window_total: 210 }] } : undefined,
    );
    const r = await listPromises(deps, WS, {});
    expect(r.total).toBe(210);
    expect(r.truncated).toBe(true);
  });

  it('反方演练：返回 total 与 truncated', async () => {
    const { deps } = makeDeps((sql) =>
      sql.includes('FROM ceo_rebuttal_rehearsals') ? { rows: [{ id: 'r1', window_total: 63 }] } : undefined,
    );
    const r = await listRebuttals(deps, WS, {});
    expect(r.total).toBe(63);
    expect(r.truncated).toBe(true);
  });

  it('hero 董事前 5 条告知分组总数', async () => {
    const { deps } = makeDeps((sql) => {
      if (sql.includes('GROUP BY d.id') && sql.includes('LIMIT 5')) {
        return { rows: [{ director_id: 'd1', name: 'A', role: 'ceo', cnt: 4, window_total: 9 }] };
      }
      return { rows: [] };
    });
    const r = await getBoardroomDashboard(deps, WS);
    expect(r.concernsTotal).toBe(9);
  });
});

describe('G-B2 · 前端显示「显示 N / 共 M」', () => {
  it.each([
    ['ConcernsRadar.tsx', '关切'],
    ['PromiseTable.tsx', '承诺'],
    ['RebuttalRehearsal.tsx', '反方'],
  ])('%s 会显示总数', (file, _label) => {
    const src = read(`webapp/src/apps/ceo/rooms/Boardroom/${file}`);
    expect(src).toMatch(/共 \{|共 \$\{|truncated/);
  });
});