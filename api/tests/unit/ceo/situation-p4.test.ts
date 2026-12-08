/**
 * Situation P4 · 态势外部化（L0 外部实体 + App 2 知识库接入）
 */
import { describe, it, expect, vi } from 'vitest';
import { listStakeholders, listSignals } from '../../../src/modules/ceo/rooms/situation/service.js';
import { ROOM_FRESHNESS_SOURCES } from '../../../src/modules/ceo/rooms/freshness.js';

describe('Situation P4 · 利益相关方与信号墙接入知识库', () => {
  it('listStakeholders 合并 L0+知识库推导与近期人工记录，过滤同名重复', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM mn_relations r')) {
        return {
          rows: [{
            entity_id: 'e1', name: '贝壳', entity_type: 'company',
            meetings_total: 22, meetings_30d: 2, meetings_90d: 10,
            last_meeting_at: '2026-12-05T00:00:00Z', risks_count: 6, decisions_count: 21,
            latest_meeting_id: 'm1', latest_meeting_title: '贝壳旅居对齐',
            latest_risk: '保底边界未定', latest_decision: null,
          }],
        };
      }
      if (sql.includes('FROM content_facts f')) return { rows: [] };
      if (sql.includes('FROM ceo_stakeholders h')) {
        return {
          rows: [
            { id: 's-dup', name: '贝壳', kind: 'partner', heat: 0.5 },
            { id: 's-new', name: '宁波银行', kind: 'investor', heat: 0.65, last_signal_at: '2026-12-01T00:00:00Z' },
          ],
        };
      }
      return { rows: [] };
    });
    const res = await listStakeholders({ db: { query } } as any, 'ws-1', {});
    expect(res.derivedCount).toBe(1);
    expect(res.items.map((x) => x.name)).toEqual(['贝壳', '宁波银行']);
    expect(res.items[0].source).toBe('l0_kb');
    expect(res.items[1].source).toBe('manual');
  });

  it('listSignals 同时返回会议外部信号与知识库研报信号（带 ref_asset_id）', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM ceo_external_signals s')) {
        return {
          rows: [{
            id: 'sig-1', stakeholder_name: '贝壳', kind: 'partner',
            signal_text: '保底条款待确认', sentiment: -0.4, captured_at: '2026-12-07T00:00:00Z',
          }],
        };
      }
      if (sql.includes('WITH ext_assets')) {
        return {
          rows: [{
            asset_id: 'asset_1', asset_title: '连锁酒店投资框架', domain: '房地产',
            doc_at: '2026-08-16T00:00:00Z', fact_id: 'f1', subject: '连锁酒店',
            statement: '国内酒店连锁化率 已提升至 41%', confidence: 0.9,
          }],
        };
      }
      return { rows: [] };
    });
    const res = await listSignals({ db: { query } } as any, 'ws-1', {});
    expect(res.kbCount).toBe(1);
    expect(res.items).toHaveLength(2);
    expect(res.items[0].source_type).toBe('ceo_signal');
    expect(res.items[1]).toMatchObject({ source_type: 'kb', ref_asset_id: 'asset_1' });
  });

  it('态势房间新鲜度改盯知识库资料与 L0 外部实体，不再被 4 月手工表拖成过期', () => {
    expect(ROOM_FRESHNESS_SOURCES.situation).toContain('assets');
    expect(ROOM_FRESHNESS_SOURCES.situation).toContain('v_mn_meeting');
    expect(ROOM_FRESHNESS_SOURCES.situation).not.toContain('ceo_stakeholders');
  });
});
