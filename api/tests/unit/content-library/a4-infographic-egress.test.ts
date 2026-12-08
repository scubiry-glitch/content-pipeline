// api/tests/unit/content-library/a4-infographic-egress.test.ts
// A4.6 单元测试：一键信息图强制走 kernel/egress 外发门禁（商密未经人工确认 0 调用 0 外发 + 审计落库）
import { describe, expect, it } from 'vitest';
import { EgressBlockedError } from '../../../src/kernel/egress/index.js';
import {
  generateStorylineInfographic,
  type ModelJobResult,
} from '../../../src/modules/content-library/index.js';

function createEgressAuditDb() {
  const audits: any[] = [];
  return {
    audits,
    async query(sql: string, params: unknown[] = []) {
      if (/^INSERT INTO kernel_egress_audit/i.test(sql.trim())) {
        const id = `audit-${audits.length + 1}`;
        audits.push({
          id,
          workspaceId: params[0],
          channel: params[1],
          destination: params[2],
          highestConfidentiality: params[3],
          decision: params[4],
          humanConfirmed: params[5],
          confirmedBy: params[6],
          itemIds: params[8],
          reason: params[10],
        });
        return { rows: [{ id }] };
      }
      return { rows: [] };
    },
  };
}

describe('A4.6 Storyline Infographic with kernel/egress gate', () => {
  const ws = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('blocks secret storyline content with 0 model calls and writes blocked audit when unconfirmed', async () => {
    const db = createEgressAuditDb();
    let modelInvoked = 0;

    await expect(
      generateStorylineInfographic(
        db as any,
        {
          workspaceId: ws,
          lineKey: 'line-secret-pricing',
          label: '核心客户报价策略',
          status: 'active',
          signalScore5: 4.5,
          members: [
            { id: 'doc-pub', title: '行业公开报告', at: '2026-12-01', confidentiality: 'public' },
            { id: 'doc-sec', title: '客户底价与商密清单', at: '2026-12-05', confidentiality: 'secret' },
          ],
          actorId: 'user-1',
        },
        {
          runJob: async () => {
            modelInvoked++;
            return { status: 'generated', calls: 1, output: '{}' };
          },
        },
      ),
    ).rejects.toThrow(EgressBlockedError);

    expect(modelInvoked).toBe(0);
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0].decision).toBe('blocked');
    expect(db.audits[0].highestConfidentiality).toBe('secret');
  });

  it('allows secret storyline after explicit human confirmation and records confirmed_allowed audit', async () => {
    const db = createEgressAuditDb();
    const res = await generateStorylineInfographic(
      db as any,
      {
        workspaceId: ws,
        lineKey: 'line-secret-pricing',
        label: '核心客户报价策略',
        status: 'active',
        signalScore5: 4.5,
        members: [
          { id: 'doc-sec', title: '客户底价与商密清单', at: '2026-12-05', confidentiality: 'secret' },
        ],
        actorId: 'user-1',
        humanConfirmed: true,
        confirmedBy: 'ceo@company.com',
        confirmationReason: '已脱敏用于内部董事会汇报',
      },
      {
        runJob: async (): Promise<ModelJobResult> => ({ status: 'disabled', calls: 0 }),
      },
    );

    expect(res.gate.decision).toBe('confirmed_allowed');
    expect(res.gate.allowed).toBe(true);
    expect(res.modelCalls).toBe(0);
    expect(res.source).toBe('deterministic_fallback');
    expect(res.svg).toContain('<svg');
    expect(res.svg).toContain('核心客户报价策略');
    expect(db.audits[0].decision).toBe('confirmed_allowed');
    expect(db.audits[0].confirmedBy).toBe('ceo@company.com');
  });

  it('auto-allows public/internal storyline and uses model infographic payload when enabled', async () => {
    const db = createEgressAuditDb();
    const res = await generateStorylineInfographic(
      db as any,
      {
        workspaceId: ws,
        lineKey: 'line-public-tech',
        label: '知识引擎演进',
        status: 'stable',
        signalScore5: 4.1,
        members: [
          { id: 'doc-1', title: '架构文档', at: '2026-12-01', confidentiality: 'public' },
        ],
        actorId: 'user-1',
      },
      {
        runJob: async (): Promise<ModelJobResult> => ({
          status: 'generated',
          calls: 1,
          output: JSON.stringify({
            headline: '知识引擎从检索走向故事线治理',
            highlights: ['17 维透视矩阵上线', '7 维流水线体检卡日更'],
          }),
        }),
      },
    );

    expect(res.gate.decision).toBe('allowed');
    expect(res.modelCalls).toBe(1);
    expect(res.source).toBe('model');
    expect(res.headline).toBe('知识引擎从检索走向故事线治理');
    expect(res.highlights).toHaveLength(2);
    expect(res.svg).toContain('知识引擎从检索走向故事线治理');
  });
});
