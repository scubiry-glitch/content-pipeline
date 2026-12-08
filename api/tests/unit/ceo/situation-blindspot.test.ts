/**
 * 态势 · 盲区雷达（CEO 房间标志 AI 功能 P5-2）
 * 纯函数部分：词面碰撞、语义差集解析、确定性发现与排序、输入指纹
 */
import { describe, it, expect } from 'vitest';
import {
  computeLexicalHits,
  parseTopicAssessments,
  buildBlindspotRadar,
  blindspotMemberHash,
  type BlindspotFacts,
} from '../../../src/modules/ceo/rooms/situation/blindspot.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';

const facts: BlindspotFacts = {
  windowWeeks: 12,
  asOfDate: '2026-12-08',
  kbCorpus: {
    uniqueExternalDocs: 250,
    totalExternalFacts: 1215,
    latestExternalDate: '2026-08-17',
  },
  kbTopics: [
    {
      topic: '酒店行业',
      kind: 'kb_topic',
      docCount: 8,
      factCount: 64,
      latestDate: '2026-03-24',
      evidence: [{ assetId: 'a1', title: '连锁酒店投资框架：如何观测行业周期', date: '2026-03-24', sampleFact: '国内酒店连锁化率达 41%' }],
    },
    {
      topic: '自如',
      kind: 'kb_entity',
      docCount: 11,
      factCount: 82,
      latestDate: '2026-03-22',
      evidence: [{ assetId: 'a2', title: '长租公寓白皮书', date: '2026-03-22', sampleFact: '自如规模与出租率对比' }],
    },
    {
      topic: '住房租赁',
      kind: 'kb_topic',
      docCount: 20,
      factCount: 95,
      latestDate: '2026-04-25',
      evidence: [{ assetId: 'a3', title: '住房租赁年度报告', date: '2026-04-25' }],
    },
    {
      topic: '工业互联网',
      kind: 'kb_topic',
      docCount: 17,
      factCount: 20,
      latestDate: '2026-03-22',
      evidence: [{ assetId: 'a4', title: '工业互联网白皮书', date: '2026-03-22' }],
    },
  ],
  meetings: [
    { id: 'm1', title: '贵阳旅居产品规划', date: '2026-11-25', scopes: ['贵阳旅居'] },
    { id: 'm2', title: '住房租赁资产证券化讨论', date: '2026-11-12', scopes: ['美租'] },
  ],
  l5Topics: [
    { id: 'l5-1', topic: '住房租赁资金回款周期如何优化', mentionCount: 4, lastActiveAt: '2026-11-20' },
  ],
};

describe('computeLexicalHits', () => {
  it('统计外部议题在会议标题/项目与 L5 议题里的直接命中次数', () => {
    expect(computeLexicalHits('住房租赁', facts)).toEqual({ meetingHits: 1, l5Hits: 1 });
    expect(computeLexicalHits('酒店行业', facts)).toEqual({ meetingHits: 0, l5Hits: 0 });
  });
});

describe('parseTopicAssessments', () => {
  it('解析 {"m":[[序号, status, relevance, reason]]}；越界、非法枚举与重复忽略；容忍代码块', () => {
    const text = '```json\n{"m":[[1,"blindspot","high","旅居推进但未对标酒店周期"],[2,"blindspot","high","同行复盘零提及"],[3,"covered","high","已讨论"],[4,"blindspot","low","无关行业"],[99,"blindspot","high","越界"],[1,"covered","low","重复"]]}\n```';
    const map = parseTopicAssessments(text, facts);
    expect(map.size).toBe(4);
    expect(map.get('酒店行业')).toMatchObject({ status: 'blindspot', relevance: 'high' });
    expect(map.get('工业互联网')).toMatchObject({ status: 'blindspot', relevance: 'low' });
  });

  it('无法解析时返回空映射', () => {
    expect(parseTopicAssessments('invalid', facts).size).toBe(0);
  });
});

describe('buildBlindspotRadar', () => {
  const assessments = parseTopicAssessments(
    JSON.stringify({
      m: [
        [1, 'blindspot', 'high', '正在推旅居却未对标连锁酒店周期研报'],
        [2, 'blindspot', 'high', '知识库 11 份自如研报近 12 周零提及'],
        [3, 'underdiscussed', 'medium', '仅讨论资金端，缺行业供需对标'],
        [4, 'blindspot', 'low', '无关历史行业资料'],
      ],
    }),
    facts,
  );
  const radar = buildBlindspotRadar(facts, assessments);

  it('过滤 low relevance 噪声，只保留高/中相关盲区并附带可点击知识库证据', () => {
    expect(radar.blindspots.map((b) => b.topic)).toEqual(['自如', '酒店行业', '住房租赁']);
    expect(radar.blindspots.find((b) => b.topic === '工业互联网')).toBeUndefined();
    expect(radar.totals).toMatchObject({
      uniqueExternalDocs: 250,
      highRelevanceBlindspots: 2,
      totalBlindspots: 2,
    });
  });

  it('生成零会议盲区、同行/监管实体盲区、讨论深度不足、知识库新鲜度 4 类发现且按严重度排序', () => {
    const kinds = radar.findings.map((f) => f.kind);
    expect(kinds).toEqual([
      'zero_meeting_blindspot',
      'entity_benchmark_ignored',
      'underdiscussed_depth_gap',
      'kb_freshness_gap',
    ]);
    expect(radar.findings[0].evidence.map((e) => e.assetId)).toContain('a1');
    expect(radar.findings[1].text).toContain('自如');
    expect(radar.findings[3].text).toContain('2026-08-17');
  });
});

describe('blindspotMemberHash & L4 归属', () => {
  it('指纹与顺序无关；外部议题或会议变化则改变', () => {
    const h1 = blindspotMemberHash(facts);
    const h2 = blindspotMemberHash({ ...facts, meetings: [...facts.meetings].reverse() });
    const h3 = blindspotMemberHash({ ...facts, kbTopics: facts.kbTopics.slice(1) });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('situation-blindspot 归属 situation 房间', () => {
    expect(roomOfAxis('situation-blindspot')).toBe('situation');
  });
});
