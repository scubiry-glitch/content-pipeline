import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { loadSameMeetingMap, refreshSameMeetings } from '../../../src/modules/meeting-notes/dedupe/sameMeetingRepository.js';

let tx: PoolClient;
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

function text(seed: string, n = 3000) {
  const chars = '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经';
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  let s = '';
  for (let i = 0; i < n; i++) { h = (Math.imul(h, 1103515245) + 12345) >>> 0; s += chars[(h >>> 16) % chars.length]; }
  return s;
}

it('真实库：检测写入 auto 映射；过期 auto 行删除；manual 行保留且不被覆盖；只看本工作区', async () => {
  const ws = randomUUID();
  await tx.query(`INSERT INTO workspaces(id, name, slug, owner_id) SELECT $1, 'dedupe-test', $2, owner_id FROM workspaces WHERE owner_id IS NOT NULL LIMIT 1`, [ws, `dd-${ws.slice(0, 8)}`]);
  const [orig, dup, other, manualA, manualB, stale] = Array.from({ length: 6 }, () => randomUUID());
  const body = text('same');
  const ins = (id: string, title: string, content: string, occurred: string) => tx.query(
    `INSERT INTO assets(id, title, content, content_type, type, workspace_id, metadata) VALUES ($1, $2, $3, 'txt', 'meeting_minutes', $4, jsonb_build_object('occurred_at', $5::text))`,
    [id, title, content, ws, occurred]);
  await ins(orig, '原始导入', body, '2026-11-13');
  await ins(dup, '重复导入', body, '2026-12-06');
  await ins(other, '另一场', text('other'), '2026-11-13');
  await ins(manualA, '人工 A', text('ma'), '2026-11-01');
  await ins(manualB, '人工 B', text('mb'), '2026-11-02');
  await tx.query(`INSERT INTO mn_meeting_same_as(workspace_id, meeting_id, canonical_meeting_id, reason, source) VALUES ($1, $2, $3, 'manual', 'manual'), ($1, $4, $3, 'duplicate', 'auto')`, [ws, manualA, manualB, stale]);

  const dry = await refreshSameMeetings(tx, ws);
  expect(dry.detected.map((d) => [d.meetingId, d.canonicalMeetingId, d.reason])).toEqual([[dup, orig, 'duplicate']]);
  expect((await loadSameMeetingMap(tx, [ws])).has(dup)).toBe(false);

  const res = await refreshSameMeetings(tx, ws, { execute: true });
  expect(res).toMatchObject({ written: 1, removed: 1 });
  const map = await loadSameMeetingMap(tx, [ws]);
  expect(Object.fromEntries(map)).toEqual({ [dup]: orig, [manualA]: manualB });
  expect(await loadSameMeetingMap(tx, [randomUUID()])).toEqual(new Map());
});
