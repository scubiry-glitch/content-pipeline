// expert-profile-diff 单元测试：验证逐项 diff 合并、POST /experts/:expertId/apply-profile
// 以及无会议但有知识库文档 / 专家材料时仍可收集原料生成画像。
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';
import {
  mergeExpertProfileFields,
  normalizeExistingExpertFields,
  type ExpertProfileFields,
} from '../../../src/modules/meeting-notes/l3/expertProfileDiff.js';
import { collectPersonProfileMaterials } from '../../../src/modules/meeting-notes/l3/personLlmProfileService.js';

const WS_ID = '95672cbf-88bb-4593-a787-264b898c762f';
const EXPERT_ID = 'E07-li-yingxin';

vi.mock('../../../src/middleware/auth.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/middleware/auth.js')>(),
  authenticate: async (request: { auth?: object }) => {
    request.auth = { via: 'session', workspace: { id: WS_ID } };
  },
}));

const guardQuery = vi.fn();
vi.mock('../../../src/db/connection.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/db/connection.js')>(),
  query: (...args: unknown[]) => guardQuery(...args),
}));

function makeFields(label: string): ExpertProfileFields {
  return {
    name: '黎颖欣',
    domain: [`${label}-领域`],
    persona: {
      style: `${label}-风格`,
      tone: `${label}-语调`,
      bias: [`${label}-偏好`],
      cognition: {
        mentalModel: `${label}-心智`,
        decisionStyle: `${label}-决策`,
        riskAttitude: `${label}-风险`,
        timeHorizon: `${label}-周期`,
        mentalModels: [{ name: `${label}-模型`, summary: 's' }],
        heuristics: [{ trigger: `${label}-t`, rule: 'r' }],
      },
      values: { excites: [], irritates: [], qualityBar: '', dealbreakers: [] },
      taste: { admires: [], disdains: [], benchmark: '' },
      voice: { disagreementStyle: `${label}-反对`, praiseStyle: `${label}-赞赏` },
      blindSpots: { knownBias: [`${label}-盲区`], weakDomains: [], selfAwareness: '' },
    },
    method: {
      frameworks: [`${label}-框架`],
      reasoning: `${label}-推理`,
      analysis_steps: [`${label}-步骤1`],
      reviewLens: { firstGlance: `${label}-第一眼`, deepDive: [], killShot: '', bonusPoints: [] },
    },
    emm: {
      critical_factors: [`${label}-因子`],
      factor_hierarchy: { [`${label}-因子`]: 0.9 },
      veto_rules: [`${label}-否决`],
    },
    output_schema: {
      format: 'structured_report',
      sections: ['结论'],
      rubrics: [{ dimension: `${label}-维度`, levels: [] }],
    },
    signature_phrases: [`${label}-金句`],
    anti_patterns: [`${label}-反模式`],
    display_metadata: {
      angle: `${label}-视角`,
      profile: { title: `${label}-头衔`, background: `${label}-背景`, personality: `${label}-性格` },
      philosophy: { core: [`${label}-理念`], quotes: [`${label}-原话`] },
      achievements: [`${label}-成就`],
    },
  };
}

describe('mergeExpertProfileFields', () => {
  it('按 fieldChoices 逐项保留旧版或采用新版', () => {
    const existing = makeFields('旧');
    const incoming = makeFields('新');

    const merged = mergeExpertProfileFields(existing, incoming, {
      domain: 'old',
      profile: 'new',
      philosophy: 'old',
      persona_core: 'old',
      cognition: 'new',
      voice_bounds: 'old',
      method: 'new',
      emm: 'old',
      rubrics: 'new',
      signature_phrases: 'old',
      anti_patterns: 'new',
    });

    expect(merged.domain).toEqual(['旧-领域']);
    expect((merged.display_metadata.profile as { title: string }).title).toBe('新-头衔');
    expect((merged.display_metadata.philosophy as { core: string[] }).core).toEqual(['旧-理念']);
    expect(merged.persona.style).toBe('旧-风格');
    expect((merged.persona.cognition as { mentalModel: string }).mentalModel).toBe('新-心智');
    expect((merged.persona.voice as { disagreementStyle: string }).disagreementStyle).toBe('旧-反对');
    expect(merged.method.frameworks).toEqual(['新-框架']);
    expect(merged.emm.veto_rules).toEqual(['旧-否决']);
    expect(merged.output_schema.rubrics[0].dimension).toBe('新-维度');
    expect(merged.signature_phrases).toEqual(['旧-金句']);
    expect(merged.anti_patterns).toEqual(['新-反模式']);
  });

  it('normalizeExistingExpertFields 正确解析字符串 JSON 字段', () => {
    const normalized = normalizeExistingExpertFields({
      name: '黎颖欣',
      domain: ['金融'],
      persona: JSON.stringify({ style: '犀利', tone: '直白' }),
      method: JSON.stringify({ frameworks: ['第一性原理'], reasoning: 'r', analysis_steps: [] }),
      emm: JSON.stringify({ critical_factors: ['现金流'], factor_hierarchy: {}, veto_rules: ['造假'] }),
      output_schema: JSON.stringify({ format: 'structured_report', sections: [], rubrics: [] }),
      signature_phrases: ['看现金流'],
      anti_patterns: ['空谈'],
      display_metadata: JSON.stringify({ profile: { title: '投资总监' } }),
    });
    expect(normalized.persona.style).toBe('犀利');
    expect(normalized.emm.veto_rules).toEqual(['造假']);
    expect((normalized.display_metadata.profile as { title: string }).title).toBe('投资总监');
  });
});

describe('POST /experts/:expertId/apply-profile', () => {
  const dbQuery = vi.fn();
  let app: ReturnType<typeof Fastify>;

  const existingRow = {
    expert_id: EXPERT_ID,
    name: '黎颖欣',
    domain: ['消费零售'],
    persona: makeFields('旧').persona,
    method: makeFields('旧').method,
    emm: makeFields('旧').emm,
    output_schema: makeFields('旧').output_schema,
    signature_phrases: ['旧-金句'],
    anti_patterns: ['旧-反模式'],
    display_metadata: makeFields('旧').display_metadata,
    updated_at: '2026-12-01T00:00:00Z',
    workspace_id: WS_ID,
  };

  const profileMd = `# 黎颖欣\n\n\`\`\`json\n${JSON.stringify({
    name: '黎颖欣',
    domain: ['新零售', '品牌增长'],
    title: '新-头衔',
    background: '新-背景',
    signature_phrases: ['新-金句'],
    anti_patterns: ['新-反模式'],
    emm: { critical_factors: ['新-因子'], factor_hierarchy: {}, veto_rules: ['新-否决'] },
    method: { frameworks: ['新-框架'], reasoning: '新-推理', analysis_steps: ['新-步骤'] },
  })}\n\`\`\``;

  beforeEach(async () => {
    vi.resetAllMocks();
    guardQuery.mockResolvedValue({ rows: [{ ok: 1 }] });
    app = Fastify();
    await app.register(createRouter({ deps: { db: { query: dbQuery } } } as unknown as MeetingNotesEngine));
  });

  afterEach(async () => {
    await app.close();
  });

  it('dryRun=true 返回完整 existing 与 preview，供前端逐项对比', async () => {
    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM expert_profiles\b/i.test(sql)) {
        return { rows: [{ ...existingRow, workspace_name: 'Default' }] };
      }
      return { rows: [] };
    });

    const res = await app.inject({
      method: 'POST',
      url: `/experts/${EXPERT_ID}/apply-profile`,
      payload: { profileContent: profileMd, domainCode: 'E07', level: 'domain', dryRun: true },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.dryRun).toBe(true);
    expect(body.willOverwrite).toBe(true);
    expect(body.existing.signature_phrases).toEqual(['旧-金句']);
    expect(body.preview.signature_phrases).toEqual(['新-金句']);
    expect(body.preview.emm.veto_rules).toEqual(['新-否决']);
  });

  it('dryRun=false 按 fieldChoices 合并并 UPDATE expert_profiles', async () => {
    let updateParams: unknown[] | null = null;
    dbQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (/FROM expert_profiles\b/i.test(sql)) {
        return { rows: [{ ...existingRow, workspace_name: 'Default' }] };
      }
      if (/UPDATE expert_profiles/i.test(sql)) {
        updateParams = params ?? null;
        return { rows: [] };
      }
      return { rows: [] };
    });

    const res = await app.inject({
      method: 'POST',
      url: `/experts/${EXPERT_ID}/apply-profile`,
      payload: {
        profileContent: profileMd,
        domainCode: 'E07',
        level: 'domain',
        fieldChoices: { signature_phrases: 'old', anti_patterns: 'new', emm: 'old', method: 'new' },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.dryRun).toBe(false);
    expect(body.wasOverwrite).toBe(true);
    expect(updateParams).not.toBeNull();
    // 参数顺序：expert_id, name, domain, persona, method, emm, output_schema, anti_patterns, signature_phrases, display_metadata
    const writtenMethod = JSON.parse(String(updateParams![4]));
    const writtenEmm = JSON.parse(String(updateParams![5]));
    const writtenAnti = updateParams![7];
    const writtenSig = updateParams![8];
    expect(writtenMethod.frameworks).toEqual(['新-框架']);
    expect(writtenEmm.veto_rules).toEqual(['旧-否决']);
    expect(writtenSig).toEqual(['旧-金句']);
    expect(writtenAnti).toEqual(['新-反模式']);
  });
});

describe('collectPersonProfileMaterials 文档与会议融合', () => {
  it('无关联会议但有知识库文档时仍返回有效原料并注入文档区块', async () => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (/FROM expert_knowledge_sources/i.test(sql)) {
          return {
            rows: [{
              id: 'ks-1',
              source_type: 'publication',
              title: '品牌增长白皮书',
              summary: '核心聚焦复购与渠道毛利',
              original_content: '内容正文：渠道毛利与复购率是消费品生死线。',
              metadata: { asset_id: 'asset_1' },
            }],
          };
        }
        if (/FROM assets\b/i.test(sql)) {
          return {
            rows: [{
              id: 'asset_2',
              title: '2026渠道复盘文档',
              type: 'file',
              content: '线下商超动销提升 25%，核心在于货盘结构优化。',
            }],
          };
        }
        return { rows: [] };
      }),
    };

    const collected = await collectPersonProfileMaterials(
      db,
      { id: null, canonical_name: '黎颖欣', aliases: [], role: '消费专家', org: null, metadata: null },
      { expertId: EXPERT_ID, assetIds: ['asset_2'], workspaceId: WS_ID },
    );

    expect(collected).not.toBeNull();
    expect(collected!.sources.meetings).toBe(0);
    expect(collected!.sources.documents).toBe(2);
    expect(collected!.userPrompt).toContain('## 知识文档与专家材料');
    expect(collected!.userPrompt).toContain('品牌增长白皮书');
    expect(collected!.userPrompt).toContain('2026渠道复盘文档');
  });
});
