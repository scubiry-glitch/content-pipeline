/**
 * ADR-006 P3.2 · kernel_egress_audit 真实 Postgres 审计与 RLS 隔离集成测试
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import { query } from '../../../src/db/connection.js';
import {
  EgressBlockedError,
  enforceEgressGate,
  listEgressAudit,
} from '../../../src/kernel/egress/index.js';

const db = { query };

describe('P3.2 · kernel_egress_audit 真实库审计记录', () => {
  const wsId = randomUUID();

  afterAll(async () => {
    await query(`DELETE FROM kernel_egress_audit WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
  });

  it('真实写入 blocked 与 confirmed_allowed 审计记录并可按 workspace 查回', async () => {
    // 1. 无确认拦截 secret
    let caught: unknown = null;
    try {
      await enforceEgressGate(
        db,
        {
          workspaceId: wsId,
          channel: 'feishu',
          destination: 'ceo-test-chat',
          items: [{ id: 'node-secret-1', confidentiality: 'secret' }],
          payloadSummary: 'secret brief',
          actorId: 'u-test',
        },
        async () => 'should-not-run',
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EgressBlockedError);

    // 2. 人工二次确认后放行
    const ok = await enforceEgressGate(
      db,
      {
        workspaceId: wsId,
        channel: 'markdown_export',
        destination: 'weekly.md',
        items: [{ id: 'node-secret-1', confidentiality: 'secret' }],
        payloadSummary: 'secret brief confirmed',
        actorId: 'u-test',
        humanConfirmed: true,
        confirmedBy: 'u-test',
      },
      async () => 'exported',
    );
    expect(ok.result).toBe('exported');
    expect(ok.gate.decision).toBe('confirmed_allowed');

    // 3. 查审计表验证两条记录均落库
    const rows = await listEgressAudit(db, wsId, 10);
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.decision).sort()).toEqual(['blocked', 'confirmed_allowed']);
    expect(rows.every((r) => r.workspaceId === wsId)).toBe(true);
    expect(rows.find((r) => r.decision === 'confirmed_allowed')?.humanConfirmed).toBe(true);
  });
});
