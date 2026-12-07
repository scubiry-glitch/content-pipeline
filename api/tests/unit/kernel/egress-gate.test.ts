/**
 * ADR-006 P3.2 · 保密分级 + 外发门禁单测
 */
import { describe, it, expect, vi } from 'vitest';
import {
  EgressBlockedError,
  enforceEgressGate,
  evaluateEgressGate,
  highestConfidentialityOf,
} from '../../../src/kernel/egress/index.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

describe('P3.2 · kernel/egress 外发门禁与保密分级', () => {
  it('最高保密级别遵循 secret > internal > public，未标注默认 internal', () => {
    expect(highestConfidentialityOf([{ id: '1', confidentiality: 'public' }]).level).toBe('public');
    expect(highestConfidentialityOf([{ id: '1' }]).level).toBe('internal');
    expect(
      highestConfidentialityOf([
        { id: '1', confidentiality: 'public' },
        { id: '2', confidentiality: 'secret' },
        { id: '3', confidentiality: 'internal' },
      ]),
    ).toEqual({ level: 'secret', secretItemIds: ['2'] });
  });

  it('secret 内容没有人工二次确认时必须拦截、不调用外发执行器，并记录 blocked 审计', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [{ id: 'audit-1' }], rowCount: 1 }));
    const executor = vi.fn(async () => ({ sent: true }));

    await expect(
      enforceEgressGate(
        { query: dbQuery },
        {
          workspaceId: WS,
          channel: 'feishu',
          destination: 'test-group',
          items: [
            { id: 'c1', confidentiality: 'internal' },
            { id: 'c2', confidentiality: 'secret' },
          ],
          payloadSummary: '今日焦点推送',
          actorId: 'u1',
        },
        executor,
      ),
    ).rejects.toBeInstanceOf(EgressBlockedError);

    expect(executor).not.toHaveBeenCalled();
    expect(dbQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = dbQuery.mock.calls[0];
    expect(sql).toContain('INSERT INTO kernel_egress_audit');
    expect(params[3]).toBe('secret');
    expect(params[4]).toBe('blocked');
    expect(params[5]).toBe(false);
  });

  it('secret 内容经过人工二次确认（humanConfirmed + confirmedBy）后放行并写 confirmed_allowed 审计', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [{ id: 'audit-2' }], rowCount: 1 }));
    const executor = vi.fn(async () => ({ delivered: true }));

    const out = await enforceEgressGate(
      { query: dbQuery },
      {
        workspaceId: WS,
        channel: 'markdown_export',
        destination: 'weekly-review.md',
        items: [{ id: 'c2', confidentiality: 'secret' }],
        payloadSummary: '每周复盘导出',
        actorId: 'u1',
        humanConfirmed: true,
        confirmedBy: 'ceo@example.com',
        confirmationReason: '内部复盘存档',
      },
      executor,
    );

    expect(executor).toHaveBeenCalledTimes(1);
    expect(out.gate.allowed).toBe(true);
    expect(out.gate.decision).toBe('confirmed_allowed');
    expect(out.gate.auditId).toBe('audit-2');
    expect(out.result).toEqual({ delivered: true });
  });

  it('internal / public 内容自动放行并记 allowed 审计', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [{ id: 'audit-3' }], rowCount: 1 }));
    const gate = await evaluateEgressGate(
      { query: dbQuery },
      {
        workspaceId: WS,
        channel: 'feishu',
        destination: 'daily-brief',
        items: [{ id: 'c1', confidentiality: 'internal' }],
        payloadSummary: '常规焦点',
        actorId: 'system',
      },
    );

    expect(gate.allowed).toBe(true);
    expect(gate.decision).toBe('allowed');
    expect(gate.requiresHumanConfirmation).toBe(false);
  });
});
