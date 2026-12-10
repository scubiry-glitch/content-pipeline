/**
 * G-B1a：董事会厅的多选范围（P1-2）。
 * `getOnePager` / `getArchives` / `computeForwardPct` / `POST /briefs/regenerate`
 * 都只取 `scopeIds[0]`，选了三个范围却只按第一个算，界面无从得知被丢了两个。
 * 这里锁定它们接受数组、用 ANY/交集语义，且重新汇编在多选时明确拒绝而不是静默取第一个。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { computeForwardPct } from '../../../src/modules/ceo/rooms/boardroom/aggregator.js';
import { computeAlignmentScore } from '../../../src/modules/ceo/rooms/compass/aggregator.js';
import { getOnePager, getArchives, getTimePie } from '../../../src/modules/ceo/rooms/compass/service.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const S1 = '11111111-1111-1111-1111-111111111111';
const S2 = '22222222-2222-2222-2222-222222222222';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

function makeDeps() {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return { rows: [] as any[] };
  });
  return { deps: { db: { query }, llm: { isAvailable: () => false } } as any, calls };
}

describe('G-B1a · 两个 scopeId 一起传下去', () => {
  it('computeForwardPct 用 ANY 语义、参数是 2 元素数组', async () => {
    const { deps, calls } = makeDeps();
    await computeForwardPct(deps, WS, [S1, S2]);
    expect(calls[0].params[0]).toEqual([S1, S2]);
    expect(calls[0].sql).toMatch(/ANY\(\$1::uuid\[\]\)/);
  });

  it('getOnePager 的简报查询拿 2 元素数组', async () => {
    const { deps, calls } = makeDeps();
    await getOnePager(deps, WS, [S1, S2]);
    const brief = calls.find((c) => /FROM ceo_briefs/.test(c.sql));
    expect(brief, '应查 ceo_briefs').toBeTruthy();
    expect(brief!.params[0]).toEqual([S1, S2]);
    expect(brief!.sql).toMatch(/ANY\(\$1::uuid\[\]\)/);
  });

  it('getOnePager 内部的 alignment / timePie 也不退回单 scope', async () => {
    const { deps, calls } = makeDeps();
    await getOnePager(deps, WS, [S1, S2]);
    const uses = calls.filter((c) => c.params[0] != null);
    for (const c of uses) expect(Array.isArray(c.params[0])).toBe(true);
  });

  it('getArchives 主线档与漂移档都拿 2 元素数组', async () => {
    const { deps, calls } = makeDeps();
    await getArchives(deps, WS, 'main', [S1, S2]);
    expect(calls[0].params[0]).toEqual([S1, S2]);
    expect(calls[0].sql).toMatch(/ANY\(\$1::uuid\[\]\)/);
    const d = makeDeps();
    await getArchives(d.deps, WS, 'drift', [S1, S2]);
    expect(d.calls[0].params[0]).toEqual([S1, S2]);
  });

  it('computeAlignmentScore 拿 2 元素数组', async () => {
    const { deps, calls } = makeDeps();
    await computeAlignmentScore(deps, WS, [S1, S2]);
    expect(calls[0].params[0]).toEqual([S1, S2]);
    expect(calls[0].sql).toMatch(/ANY\(\$1::uuid\[\]\)/);
  });

  it('getTimePie 的会议过滤也按 2 个 scope 过滤', async () => {
    const { deps, calls } = makeDeps();
    await getTimePie(deps, WS, [S1, S2]);
    const meet = calls.find((c) => /FROM v_mn_meeting/.test(c.sql));
    expect(meet, '应查会议').toBeTruthy();
    expect(meet!.params[2]).toEqual([S1, S2]);
    expect(meet!.sql).toMatch(/ANY\(\$3::uuid\[\]\)/);
  });
});

describe('G-B1a · 路由层不再静默取第一个', () => {
  it('boardroom 的 /one-pager 与 /archives 直接传 scopeIds', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/router.ts');
    expect(src).not.toContain('scopeIds?.[0]');
    expect(src).toMatch(/getOnePager\(engine\.deps, wsId, scopeIds\)/);
    expect(src).toMatch(/getArchives\(engine\.deps, wsId, tab === 'drift' \? 'drift' : 'main', scopeIds\)/);
  });

  it('重新汇编在多选时明确拒绝，不静默取第一个', () => {
    const src = read('api/src/modules/ceo/rooms/boardroom/router.ts');
    expect(src).toMatch(/MULTI_SCOPE/);
  });
});