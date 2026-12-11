// CEO finding 用户状态：知道了 / 暂时别提（G-F2）
// Relates: 03-architecture/ADR/006-ceo-snr-audit-2026-12-10.md §12 G-F2 / D-F2（§10 finding 状态）

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SNOOZE_DAYS,
  isMuted,
  listFindingStates,
  parseFindingStateInput,
  setFindingState,
  withFindingKeys,
} from '../../../src/modules/ceo/rooms/findingStates.js';
import { findingKey } from '../../../src/modules/ceo/shared/findingKey.js';
import { FLAGSHIP_ROOM_SPECS, extractRoomPulse, getRoomsPulse, pickPriorityRoom } from '../../../src/modules/ceo/rooms/pulse.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const API = resolve(HERE, '../../..');
const spec = (room: string) => FLAGSHIP_ROOM_SPECS.find((s) => s.room === room)!;
const now = new Date('2026-12-11T00:00:00Z');

const hi = (id: string) => ({ kind: 'k', severity: 'high', text: id, evidence: [{ meetingId: id }] });
const med = (id: string) => ({ kind: 'k', severity: 'medium', text: id, evidence: [{ meetingId: id }] });

describe('withFindingKeys', () => {
  it('给 findings / observations 每条补 key，不改原对象', () => {
    const audit = { headline: 'h', findings: [hi('m1')] };
    const out = withFindingKeys('tower', audit)!;
    expect(out.findings[0].key).toBe(findingKey('tower', hi('m1')));
    expect((audit.findings[0] as any).key).toBeUndefined();
    const balcony = withFindingKeys('balcony', { observations: [med('m2')] })!;
    expect(balcony.observations[0].key).toBe(findingKey('balcony', med('m2')));
    expect(withFindingKeys('tower', null)).toBeNull();
  });
});

describe('状态读写', () => {
  it(`isMuted：acked 一直有效；snoozed 到期前有效（默认 ${SNOOZE_DAYS} 天）`, () => {
    expect(SNOOZE_DAYS).toBe(14);
    expect(isMuted({ state: 'acked', snoozeUntil: null }, now)).toBe(true);
    expect(isMuted({ state: 'snoozed', snoozeUntil: '2026-12-20T00:00:00Z' }, now)).toBe(true);
    expect(isMuted({ state: 'snoozed', snoozeUntil: '2026-12-01T00:00:00Z' }, now)).toBe(false);
  });

  it('输入校验：房间、状态、key 格式', () => {
    const key = 'a'.repeat(16);
    expect(parseFindingStateInput(key, { room: 'tower', state: 'acked' })).toEqual({ key, room: 'tower', state: 'acked' });
    expect(() => parseFindingStateInput(key, { room: 'nope', state: 'acked' })).toThrow();
    expect(() => parseFindingStateInput(key, { room: 'tower', state: 'done' })).toThrow();
    expect(() => parseFindingStateInput('../x', { room: 'tower', state: 'acked' })).toThrow();
  });

  it('写入严格按工作区；snoozed 写入 now + 14 天；clear 删除', async () => {
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    const db = { query: async (sql: string, params: unknown[] = []) => { seen.push({ sql, params }); return { rows: [] }; } };
    const key = 'b'.repeat(16);
    await setFindingState(db, 'ws-1', { key, room: 'tower', state: 'snoozed' }, now);
    expect(seen[0].sql).toMatch(/INSERT INTO ceo_finding_states/);
    expect(seen[0].sql).toMatch(/ON CONFLICT \(workspace_id, finding_key\)/);
    expect(seen[0].params).toEqual(['ws-1', key, 'tower', 'snoozed', '2026-12-25T00:00:00.000Z']);
    await setFindingState(db, 'ws-1', { key, room: 'tower', state: 'clear' }, now);
    expect(seen[1].sql).toMatch(/DELETE FROM ceo_finding_states WHERE workspace_id = \$1::uuid AND finding_key = \$2/);
  });

  it('读取严格按工作区，只返回仍生效的状态', async () => {
    let captured = '';
    const db = { query: async (sql: string) => { captured = sql; return { rows: [{ finding_key: 'k1', room: 'tower', state: 'acked', snooze_until: null, updated_at: now }] }; } };
    const rows = await listFindingStates(db, 'ws-1', { room: 'tower', now });
    expect(captured).toMatch(/workspace_id = \$1::uuid/);
    expect(captured).not.toMatch(/IS NULL OR/);
    expect(captured).toMatch(/state = 'acked' OR snooze_until > \$2/);
    expect(rows).toEqual([{ findingKey: 'k1', room: 'tower', state: 'acked', snoozeUntil: null }]);
  });
});

describe('pulse · 知道了 / 别再提 / 新 / 持续 / 已消失', () => {
  const row = (id: string, findings: unknown[]) => ({ id, generated_at: now.toISOString(), payload: { headline: 'h', findings } });

  it('已"知道了"的 high 不计入 highSeverityCount；全部 finding 都已处理的房间不进推荐', () => {
    const muted = new Set([findingKey('tower', hi('m1'))]);
    const a = extractRoomPulse(spec('tower'), row('r1', [hi('m1'), hi('m2')]), null, false, now, { muted });
    expect(a.highSeverityCount).toBe(1);
    expect(a.mutedCount).toBe(1);
    const all = extractRoomPulse(spec('tower'), row('r1', [hi('m1')]), null, false, now, { muted });
    expect(all.highSeverityCount).toBe(0);
    expect(pickPriorityRoom({ rooms: { tower: all } as any })).toBeNull();
  });

  it('与上一版结果比较：新 / 持续 / 已消失', () => {
    const prev = { findings: [hi('m1'), med('m2')] };
    const a = extractRoomPulse(spec('tower'), row('r2', [hi('m1'), hi('m3')]), null, false, now, { previousPayload: prev });
    expect(a).toMatchObject({ newCount: 1, persistingCount: 1, resolvedCount: 1 });
    const first = extractRoomPulse(spec('tower'), row('r1', [hi('m1')]), null, false, now);
    expect(first).toMatchObject({ newCount: null, persistingCount: null, resolvedCount: null });
  });

  it('getRoomsPulse：读上一版结果与用户状态；状态读取失败记入 failedSources', async () => {
    const mk = (failStates: boolean) => ({
      query: async (sql: string) => {
        if (sql.includes('FROM ceo_tower_delay_shapes')) {
          expect(sql).toMatch(/LIMIT 2/);
          return { rows: [row('r2', [hi('m1'), hi('m3')]), row('r1', [hi('m1')])] };
        }
        if (sql.includes('FROM ceo_finding_states')) {
          if (failStates) throw new Error('missing table');
          return { rows: [{ finding_key: findingKey('tower', hi('m3')), room: 'tower', state: 'acked', snooze_until: null }] };
        }
        return { rows: [] };
      },
    });
    const ok = await getRoomsPulse(mk(false) as any, 'ws-1', { now });
    expect(ok.rooms.tower).toMatchObject({ rowId: 'r2', newCount: 1, persistingCount: 1, mutedCount: 1, highSeverityCount: 1 });
    const bad = await getRoomsPulse(mk(true) as any, 'ws-1', { now });
    expect(bad.failedSources).toContain('states');
    expect(bad.rooms.tower.highSeverityCount).toBe(2);
  });
});

describe('接线', () => {
  it('迁移 021 已登记，表带主键与工作区 RLS', () => {
    expect(readFileSync(join(API, 'src/db/ensureCeoSchema.ts'), 'utf8')).toContain("'021-finding-states.sql'");
    const sql = readFileSync(join(API, 'src/modules/ceo/migrations/021-finding-states.sql'), 'utf8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS ceo_finding_states/);
    expect(sql).toMatch(/PRIMARY KEY \(workspace_id, finding_key\)/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
  });

  it.each([
    ['compass', 'compass/router.ts'],
    ['boardroom', 'boardroom/router.ts'],
    ['tower', 'tower/router.ts'],
    ['war-room', 'war-room/router.ts'],
    ['situation', 'situation/router.ts'],
    ['balcony', 'balcony/router.ts'],
  ])('%s hero 接口返回带 key 的 finding', (room, rel) => {
    const src = readFileSync(join(API, 'src/modules/ceo/rooms', rel), 'utf8');
    expect(src).toContain(`withFindingKeys('${room}'`);
  });

  it('路由注册 GET / PUT /rooms/finding-states', () => {
    const src = readFileSync(join(API, 'src/modules/ceo/router.ts'), 'utf8');
    expect(src).toMatch(/fastify\.get\('\/rooms\/finding-states'/);
    expect(src).toMatch(/fastify\.put\('\/rooms\/finding-states\/:key'/);
  });
});
