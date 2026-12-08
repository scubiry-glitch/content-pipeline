/**
 * 承诺状态人工更新（规划台"承诺清理"）集成测试（真实 Postgres）：
 *  - 人工状态写成 created_by='human' 的关系边，再由 derivedRefresher 派生 mn_commitments.state
 *  - 再次刷新（模拟夜间/重跑）后人工结果保持
 *  - 支持 完成 / 取消 / 延期（新截止日，回到 on_track）/ 标记逾期，可来回切换
 *  - 跨 workspace 拒绝
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import { query } from '../../../src/db/connection.js';
import { setCommitmentStatus, CommitmentStatusError } from '../../../src/modules/meeting-notes/review/commitmentStatusService.js';
import { refreshDerived } from '../../../src/modules/meeting-notes/l3/derivedRefresher.js';

const db = { query };

describe('承诺状态人工更新 · sticky', () => {
  const wsId = randomUUID();
  const meetingId = randomUUID();
  const cmtId = randomUUID();

  afterAll(async () => {
    await query(`DELETE FROM mn_relations WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM mn_commitments WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM assets WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM workspaces WHERE id = $1::uuid`, [wsId]).catch(() => {});
  });

  const stateOf = async () =>
    (await query(`SELECT state, due_at, progress FROM mn_commitments WHERE id = $1::uuid`, [cmtId])).rows[0];

  it('完成 / 取消 / 延期 / 逾期 均能落地且在刷新后保持', async () => {
    const uRes = await query(`SELECT id FROM users LIMIT 1`);
    const ownerId = uRes.rows[0]?.id ?? randomUUID();
    await query(`INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1::uuid, 'Commitment Status Test WS', $2, $3::uuid)`,
      [wsId, `cmt-status-${wsId.slice(0, 8)}`, ownerId]);
    await query(`INSERT INTO assets (id, title, content, content_type, workspace_id, type)
                 VALUES ($1, 'Commitment Status Test Meeting', 'x', 'text/plain', $2::uuid, 'meeting_note')`, [meetingId, wsId]);
    await query(`INSERT INTO mn_commitments (id, meeting_id, text, state, source, workspace_id, node_status, due_at)
                 VALUES ($1::uuid, $2::uuid, '提交退出路径对比', 'on_track', 'staged', $3::uuid, 'active', NOW() - INTERVAL '3 days')`,
      [cmtId, meetingId, wsId]);

    // 完成
    const r1 = await setCommitmentStatus(db, cmtId, { status: 'done' }, { workspaceId: wsId, actor: 'tester' });
    expect(r1.state).toBe('done');
    await refreshDerived(db, [{ type: 'mn.commitment', id: cmtId }]);
    expect((await stateOf()).state).toBe('done');
    expect(Number((await stateOf()).progress)).toBe(1);

    // 改为取消
    expect((await setCommitmentStatus(db, cmtId, { status: 'cancelled', note: '方向调整' }, { workspaceId: wsId })).state).toBe('cancelled');
    await refreshDerived(db, [{ type: 'mn.commitment', id: cmtId }]);
    expect((await stateOf()).state).toBe('cancelled');

    // 延期：重新打开并给新截止日
    const newDue = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const r3 = await setCommitmentStatus(db, cmtId, { status: 'on_track', newDue }, { workspaceId: wsId });
    expect(r3.state).toBe('on_track');
    // 截止日按悉尼日历日解释（服务器时区）
    const sydDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date((await stateOf()).due_at));
    expect(sydDay).toBe(newDue);
    await refreshDerived(db, [{ type: 'mn.commitment', id: cmtId }]);
    expect((await stateOf()).state).toBe('on_track');

    // 标记逾期
    expect((await setCommitmentStatus(db, cmtId, { status: 'slipped' }, { workspaceId: wsId })).state).toBe('slipped');
    await refreshDerived(db, [{ type: 'mn.commitment', id: cmtId }]);
    expect((await stateOf()).state).toBe('slipped');

    // 再完成：逾期标记被人工撤回
    expect((await setCommitmentStatus(db, cmtId, { status: 'done' }, { workspaceId: wsId })).state).toBe('done');

    // 只有 human 边
    const rels = await query(`SELECT DISTINCT created_by FROM mn_relations WHERE dst_id = $1::uuid`, [cmtId]);
    expect(rels.rows.map((r: any) => r.created_by)).toEqual(['human']);
  });

  it('跨 workspace / 不存在 / 非法状态 拒绝', async () => {
    await expect(setCommitmentStatus(db, cmtId, { status: 'done' }, { workspaceId: randomUUID() }))
      .rejects.toMatchObject({ code: 'WS_MISMATCH' });
    await expect(setCommitmentStatus(db, randomUUID(), { status: 'done' }, { workspaceId: wsId }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setCommitmentStatus(db, cmtId, { status: 'bogus' as any }, { workspaceId: wsId }))
      .rejects.toBeInstanceOf(CommitmentStatusError);
  });
});
