/**
 * App 2 → CEO 态势房间只读数据桥（P4 态势外部化 / P5-2 盲区雷达）
 */
import { describe, it, expect } from 'vitest';
import {
  classifyExternalStakeholderKind,
  computeExternalStakeholderHeat,
  isNoiseEntityName,
  isStopKbTopic,
  listDerivedExternalStakeholders,
  collectKbExternalTopics,
} from '../../../src/modules/content-library/ceoBridge/situationFeed.js';

describe('situationFeed 纯函数', () => {
  it('按外部主体名称准确归类 regulator / investor / press / customer / partner', () => {
    expect(classifyExternalStakeholderKind('住建厅')).toBe('regulator');
    expect(classifyExternalStakeholderKind('国家数据局')).toBe('regulator');
    expect(classifyExternalStakeholderKind('江苏银行')).toBe('investor');
    expect(classifyExternalStakeholderKind('信托公司')).toBe('investor');
    expect(classifyExternalStakeholderKind('36氪财经')).toBe('press');
    expect(classifyExternalStakeholderKind('签约业主')).toBe('customer');
    expect(classifyExternalStakeholderKind('贝壳')).toBe('partner');
  });

  it('过滤通用占位词与研报出品机构名', () => {
    expect(isNoiseEntityName('customers')).toBe(true);
    expect(isNoiseEntityName('公司')).toBe(true);
    expect(isNoiseEntityName('2025年')).toBe(true);
    expect(isNoiseEntityName('贝壳')).toBe(false);

    expect(isStopKbTopic('未分类')).toBe(true);
    expect(isStopKbTopic('中信证券')).toBe(true);
    expect(isStopKbTopic('2019')).toBe(true);
    expect(isStopKbTopic('酒店行业')).toBe(false);
    expect(isStopKbTopic('自如')).toBe(false);
  });

  it('热度计算反映近 30/90 天会议动量、风险、知识库深度及陈旧衰减', () => {
    const now = new Date('2026-12-08T00:00:00Z');
    const hot = computeExternalStakeholderHeat({
      meetings30d: 3, meetings90d: 8, meetingsTotal: 12, risksCount: 4, kbDocsCount: 5,
      lastSignalAt: '2026-12-05T00:00:00Z', now,
    });
    const cold = computeExternalStakeholderHeat({
      meetings30d: 0, meetings90d: 0, meetingsTotal: 1, risksCount: 0, kbDocsCount: 0,
      lastSignalAt: '2026-04-01T00:00:00Z', now,
    });
    expect(hot).toBeGreaterThan(0.7);
    expect(cold).toBeLessThan(0.25);
    expect(hot).toBeLessThanOrEqual(0.98);
    expect(cold).toBeGreaterThanOrEqual(0.15);
  });
});

describe('listDerivedExternalStakeholders & collectKbExternalTopics', () => {
  it('合并 L0 会议实体与知识库高频外部实体，过滤噪声，按热度排序', async () => {
    let call = 0;
    const db: any = {
      query: async () => {
        call += 1;
        if (call === 1) {
          return {
            rows: [
              {
                entity_id: 'e1', name: '贝壳', entity_type: 'company',
                meetings_total: 22, meetings_30d: 2, meetings_90d: 10,
                last_meeting_at: '2026-12-05T00:00:00Z', risks_count: 6, decisions_count: 21,
                latest_meeting_id: 'm1', latest_meeting_title: '贝壳旅居对齐',
                latest_risk: '合作保底条款待明确', latest_decision: null,
              },
              {
                entity_id: 'e2', name: 'customers', entity_type: 'organization',
                meetings_total: 6, meetings_30d: 1, meetings_90d: 2,
                last_meeting_at: '2026-11-17T00:00:00Z', risks_count: 5, decisions_count: 6,
                latest_meeting_id: 'm2', latest_meeting_title: '客户会', latest_risk: null, latest_decision: null,
              },
            ],
          };
        }
        return {
          rows: [
            {
              name: '证监会', kb_docs: 12, last_kb_at: '2026-03-22T00:00:00Z',
              latest_asset_id: 'a1', latest_asset_title: '金融科技监管研报',
              top_fact: '证监会 收紧 资产证券化审核标准',
            },
          ],
        };
      },
    };
    const items = await listDerivedExternalStakeholders(db, 'ws-1', { now: new Date('2026-12-08T00:00:00Z') });
    expect(items.map((x) => x.name)).toEqual(['贝壳', '证监会']);
    expect(items[0]).toMatchObject({ kind: 'partner', source: 'l0_kb', latest_meeting_id: 'm1' });
    expect(items[1]).toMatchObject({ kind: 'regulator', kb_docs_count: 12, latest_asset_id: 'a1' });
  });

  it('collectKbExternalTopics 去重合并标签与主体事实并过滤研报机构名', async () => {
    let call = 0;
    const db: any = {
      query: async () => {
        call += 1;
        if (call === 1) return { rows: [{ unique_docs: 250, latest_dt: '2026-08-16T00:00:00Z', total_facts: 4263 }] };
        if (call === 2) {
          return {
            rows: [
              { topic: '中信证券', doc_count: 15, latest_dt: '2026-03-22T00:00:00Z', evidence: [] },
              {
                topic: '酒店行业', doc_count: 8, latest_dt: '2026-03-24T00:00:00Z',
                evidence: [{ assetId: 'a1', title: '连锁酒店投资框架', date: '2026-03-24T00:00:00Z' }],
              },
            ],
          };
        }
        return {
          rows: [
            {
              topic: '酒店行业', doc_count: 5, fact_count: 42, latest_dt: '2026-03-24T00:00:00Z',
              evidence: [{ assetId: 'a1', title: '连锁酒店投资框架', date: '2026-03-24T00:00:00Z', sampleFact: '酒店连锁化率达 35%' }],
            },
            {
              topic: '自如', doc_count: 11, fact_count: 82, latest_dt: '2026-03-22T00:00:00Z',
              evidence: [{ assetId: 'a2', title: '长租公寓白皮书', date: '2026-03-22T00:00:00Z', sampleFact: '自如 管理房源超 100 万间' }],
            },
          ],
        };
      },
    };
    const corpus = await collectKbExternalTopics(db, 'ws-1');
    expect(corpus.uniqueExternalDocs).toBe(250);
    expect(corpus.topics.map((t) => t.topic)).toEqual(['自如', '酒店行业']);
    expect(corpus.topics[1].docCount).toBe(8);
    expect(corpus.topics[1].factCount).toBe(42);
    expect(corpus.topics[1].evidence[0].sampleFact).toContain('35%');
  });
});
