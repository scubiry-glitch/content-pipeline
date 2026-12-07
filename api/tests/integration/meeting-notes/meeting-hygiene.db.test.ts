import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { findAnalyzedDuplicate } from '../../../src/modules/meeting-notes/dedupe/duplicateGate.js';
import { runMeetingHygiene } from '../../../src/modules/meeting-notes/hygiene/dailyHygiene.js';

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

async function setup() {
  const ws = randomUUID();
  await tx.query(`INSERT INTO workspaces(id, name, slug, owner_id) SELECT $1, 'hygiene-test', $2, owner_id FROM workspaces WHERE owner_id IS NOT NULL LIMIT 1`, [ws, `hy-${ws.slice(0, 8)}`]);
  const ins = (id: string, title: string, content: string, occurred: string, analysis?: any) => tx.query(
    `INSERT INTO assets(id, title, content, content_type, type, workspace_id, metadata)
     VALUES ($1, $2, $3, 'txt', 'meeting_minutes', $4, jsonb_build_object('occurred_at', $5::text) || $6::jsonb)`,
    [id, title, content, ws, occurred, JSON.stringify(analysis ? { analysis } : {})]);
  return { ws, ins };
}

it('重复文档：规范文档已分析 → 判为重复；规范文档本身 / 规范文档未分析 → 不拦；人工映射优先', async () => {
  const { ws, ins } = await setup();
  const [orig, dup, fresh, freshDup, manual] = Array.from({ length: 5 }, () => randomUUID());
  const body = text('same');
  await ins(orig, '原始导入', body, '2026-11-13', { summary: { decision: '已分析' } });
  await ins(dup, '重复导入', body, '2026-12-06');
  expect(await findAnalyzedDuplicate(tx, dup)).toMatchObject({ canonicalMeetingId: orig, reason: 'duplicate', source: 'detected' });
  expect(await findAnalyzedDuplicate(tx, orig)).toBeNull();

  // 规范文档还没分析过：不拦（否则谁都不分析）
  const other = text('other');
  await ins(fresh, '新会议', other, '2026-11-20');
  await ins(freshDup, '新会议副本', other, '2026-11-21');
  const a = await findAnalyzedDuplicate(tx, freshDup);
  const b = await findAnalyzedDuplicate(tx, fresh);
  expect(a).toBeNull();
  expect(b).toBeNull();

  // 人工映射：内容不像也按映射走
  await ins(manual, '人工标注', text('manual'), '2026-11-13');
  await tx.query(`INSERT INTO mn_meeting_same_as(workspace_id, meeting_id, canonical_meeting_id, reason, source) VALUES ($1, $2, $3, 'manual', 'manual')`, [ws, manual, orig]);
  expect(await findAnalyzedDuplicate(tx, manual)).toMatchObject({ canonicalMeetingId: orig, source: 'mapped' });
});

it('每日整理：写同场映射、给通用会议名起标题、记录 mn_hygiene_daily；同一天重跑覆盖', async () => {
  const { ws, ins } = await setup();
  const [orig, dup, quick] = Array.from({ length: 3 }, () => randomUUID());
  const body = text('same');
  await ins(orig, '原始导入', body, '2026-11-13', { summary: { decision: '已分析' } });
  await ins(dup, '重复导入', body, '2026-12-06');
  await ins(quick, '20261125153919-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', text('quick'), '2026-11-25',
    { summary: { decision: '会议明确只做15天以上中长期旅居。' } });

  let calls = 0;
  const llm = { async completeWithSystem() { calls++; return JSON.stringify({ titles: [{ id: '1', title: '旅居定位：只做中长期' }] }); } };
  const [r] = await runMeetingHygiene({ db: tx as any, llm, workspaceIds: [ws], day: '2026-12-08', log: () => {} });
  expect(r.status).toBe('ok');
  expect(r.sameMeeting).toMatchObject({ mapped: 1, written: 1 });
  expect(r.titles).toMatchObject({ renamed: 1 });
  expect(calls).toBe(1);
  expect((await tx.query(`SELECT title FROM assets WHERE id = $1`, [quick])).rows[0].title).toBe('2026-11-25 旅居定位：只做中长期');
  expect((await tx.query(`SELECT canonical_meeting_id FROM mn_meeting_same_as WHERE meeting_id = $1`, [dup])).rows[0].canonical_meeting_id).toBe(orig);

  // 重跑：已起过名的不再调 LLM；记录覆盖为一行
  await runMeetingHygiene({ db: tx as any, llm, workspaceIds: [ws], day: '2026-12-08', log: () => {} });
  expect(calls).toBe(1);
  const rows = await tx.query(`SELECT status, llm_calls FROM mn_hygiene_daily WHERE workspace_id = $1`, [ws]);
  expect(rows.rows).toEqual([{ status: 'ok', llm_calls: 0 }]);
});

it('起过新标题的文档仍按原标题识别同一录音（录音时间戳只在原标题里）', async () => {
  const { ws, ins } = await setup();
  const { refreshSameMeetings } = await import('../../../src/modules/meeting-notes/dedupe/sameMeetingRepository.js');
  const [a, b] = [randomUUID(), randomUUID()];
  const full = text('rec', 4000);
  await ins(a, '2026-11-25 旅居定位：只做中长期', full, '2026-11-25');
  await tx.query(`UPDATE assets SET metadata = metadata || jsonb_build_object('originalTitle', '20261125153919-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', 'titleSource', 'summary') WHERE id = $1`, [a]);
  // 同一录音的另一份转写：只有六成内容重合，靠录音时间戳识别
  await ins(b, '20261125153919-赵一濛(千丈松)的快速会议-逐字稿文本-2', full.slice(0, 2400) + text('noise', 1600), '2026-11-25');
  const r = await refreshSameMeetings(tx, ws);
  expect(r.detected.map((d) => d.reason)).toEqual(['same_recording']);
});
