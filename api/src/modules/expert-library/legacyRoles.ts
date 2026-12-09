// 旧版专家库（v2.0）并入本模块的适配层 · ADR-007 G2.4a
//
// 背景：旧 `experts` / `expert_library` 两张表 + `services/expertLibrary.ts` 已下线。
// 旧表里的"角色"（fact_checker / logic_checker / domain_expert / reader_rep）在新版里没有对应字段，
// 约定存在 `expert_profiles.display_metadata.role`；`legacyRowToProfile` 负责把旧行变成合法 Profile。
//
// 本文件是旧表数据与蓝军评审（agents/blueTeam.ts）访问新版的唯一入口；迁移脚本
// `scripts/migrate-legacy-experts.ts` 也只用这里导出的函数。

import type { ExpertProfile } from './types.js';

export const EXPERT_ROLES = ['fact_checker', 'logic_checker', 'domain_expert', 'reader_rep'] as const;
export type ExpertRole = (typeof EXPERT_ROLES)[number];

export const ROLE_NAMES: Record<ExpertRole, string> = {
  fact_checker: '事实核查员',
  logic_checker: '逻辑检察官',
  domain_expert: '行业专家',
  reader_rep: '读者代表',
};

export const ROLE_DESCRIPTIONS: Record<ExpertRole, string> = {
  fact_checker: '专注准确性检查（数字、日期、来源、单位）',
  logic_checker: '专注严密性检查（因果推理、归因逻辑、论证跳跃）',
  domain_expert: '专注专业度检查（术语使用、趋势判断、洞察深度）',
  reader_rep: '专注可读性检查（流畅度、晦涩程度、段落长度）',
};

/** 每个角色默认的输出结构，迁移时填进 output_schema，保证引擎能直接调用 */
const ROLE_SECTIONS: Record<ExpertRole, string[]> = {
  fact_checker: ['需核实的事实', '数字与日期', '来源可靠性', '结论'],
  logic_checker: ['论证链条', '因果与归因', '论证跳跃', '结论'],
  domain_expert: ['术语使用', '趋势判断', '洞察深度', '结论'],
  reader_rep: ['流畅度', '晦涩段落', '段落长度', '结论'],
};

export type LegacyExpertTable = 'experts' | 'expert_library';

export interface LegacyExpertRow {
  table: LegacyExpertTable;
  /** experts.angle：challenger / expander / synthesizer / reader；expert_library.role：四个评审角色之一 */
  role: string | null;
  name: string;
  title?: string | null;
  company?: string | null;
  domain?: string | null;
  domains?: string[] | string | null;
  bio?: string | null;
  system_prompt?: string | null;
  expertise_level?: number | string | null;
  status?: string | null;
  /** 旧行主键（experts.id 是 uuid；expert_library.id 是字符串） */
  id: string;
}

export type RoleTaggedProfile = ExpertProfile & { display_metadata: Record<string, unknown> };

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string') {
    // pg 对 TEXT[] 可能返回 '{a,b}' 字面量
    const inner = v.replace(/^\{|\}$/g, '');
    return inner.split(/,{1,2}|、|,|;/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'expert';
}

export function isExpertRole(v: unknown): v is ExpertRole {
  return typeof v === 'string' && (EXPERT_ROLES as readonly string[]).includes(v);
}

/** 把旧表的 angle / role 归一到四个评审角色；归不了的按 domain_expert */
export function normalizeRole(role: string | null | undefined): ExpertRole {
  if (isExpertRole(role)) return role;
  if (role === 'reader') return 'reader_rep';
  return 'domain_expert';
}

/** 从 display_metadata 取角色；不是四个之一返回 null */
export function roleFromDisplayMeta(dm: unknown): ExpertRole | null {
  return isExpertRole((dm as { role?: unknown } | null)?.role) ? ((dm as { role: ExpertRole }).role) : null;
}

/**
 * 旧行 → 合法 ExpertProfile。确定性：同一行永远生成同一个 expert_id，迁移脚本据此做到幂等。
 * bio 这类"名片"信息新结构里没有格子，放 display_metadata 原样保留，不丢。
 */
export function legacyRowToProfile(row: LegacyExpertRow): RoleTaggedProfile {
  const role = normalizeRole(row.role);
  const domains = row.domains ? asStringArray(row.domains) : asStringArray(row.domain);
  const bio = (row.bio ?? '').trim();
  const reasoning = [row.title, bio].filter(Boolean).join('。');
  const legacyId = `${slug(row.name)}-${slug(row.id)}`.slice(0, 50 - 'legacy-'.length).replace(/-+$/, '');

  return {
    expert_id: `legacy-${legacyId}`,
    name: row.name,
    domain: domains,
    persona: {
      style: row.system_prompt?.trim() || `${ROLE_NAMES[role]}视角，基于实践经验的直接判断`,
      tone: '专业、克制',
      bias: [],
      cognition: {
        mentalModel: reasoning || ROLE_DESCRIPTIONS[role],
        decisionStyle: '先核对事实，再给判断',
        riskAttitude: '存疑时明说，不替读者下结论',
        timeHorizon: '当下',
      },
    },
    method: {
      frameworks: [],
      reasoning: reasoning || ROLE_DESCRIPTIONS[role],
      analysis_steps: [ROLE_DESCRIPTIONS[role], '逐条对照原文找证据', '给出可执行的修改意见'],
    },
    constraints: { must_conclude: true, allow_assumption: false },
    output_schema: { format: 'structured_report', sections: ROLE_SECTIONS[role] },
    anti_patterns: [],
    signature_phrases: [],
    display_metadata: {
      source: 'legacy',
      legacy_table: row.table,
      legacy_id: row.id,
      role,
      legacy_role: row.role ?? null,
      title: row.title ?? null,
      company: row.company ?? null,
      bio: bio || null,
      expertise_level: row.expertise_level ?? null,
      status: row.status ?? null,
    },
  };
}

/** 列出带角色的专家（蓝军评审员名单）。不传 role 则四个角色都返回。 */
export async function listExpertsByRole(
  db: { query(sql: string, params?: any[]): Promise<{ rows: any[] }> },
  role?: ExpertRole | null,
  opts: { includeInactive?: boolean } = {},
): Promise<Array<{ expert_id: string; name: string; title: string; role: ExpertRole; domains: string[]; bio: string | null; profile: ExpertProfile }>> {
  const params: unknown[] = [];
  let sql = `SELECT * FROM expert_profiles WHERE COALESCE(display_metadata->>'role', '') <> ''`;
  if (role) {
    sql += ` AND display_metadata->>'role' = $${params.length + 1}`;
    params.push(role);
  }
  if (!opts.includeInactive) sql += ` AND is_active = true`;
  sql += ` ORDER BY name`;
  const result = await db.query(sql, params as any[]);
  return result.rows.flatMap((r) => {
    const found = roleFromDisplayMeta(r.display_metadata);
    if (!found) return [];
    const dm = (r.display_metadata ?? {}) as Record<string, unknown>;
    return [{
      expert_id: r.expert_id,
      name: r.name,
      title: typeof dm.title === 'string' && dm.title ? dm.title : ROLE_NAMES[found],
      role: found,
      domains: asStringArray(r.domain),
      bio: typeof dm.bio === 'string' ? dm.bio : null,
      profile: {
        expert_id: r.expert_id,
        name: r.name,
        domain: asStringArray(r.domain),
        persona: r.persona || { style: '', tone: '', bias: [] },
        method: r.method || { frameworks: [], reasoning: '', analysis_steps: [] },
        emm: r.emm || undefined,
        constraints: r.constraints_config || { must_conclude: true, allow_assumption: false },
        output_schema: r.output_schema || { format: 'structured_report', sections: [] },
        anti_patterns: asStringArray(r.anti_patterns),
        signature_phrases: asStringArray(r.signature_phrases),
      },
    }];
  });
}

/** 写入 expert_profiles；expert_id 已存在则跳过（幂等）。返回 'inserted' | 'skipped'。 */
export async function insertLegacyProfile(
  db: { query(sql: string, params?: any[]): Promise<{ rows: any[]; rowCount?: number | null }> },
  profile: RoleTaggedProfile,
): Promise<'inserted' | 'skipped'> {
  const result = await db.query(
    `INSERT INTO expert_profiles
       (expert_id, name, domain, persona, method, emm, constraints_config, output_schema,
        anti_patterns, signature_phrases, display_metadata, is_active)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11::jsonb,true)
     ON CONFLICT (expert_id) DO NOTHING`,
    [
      profile.expert_id, profile.name, profile.domain, JSON.stringify(profile.persona),
      JSON.stringify(profile.method), profile.emm ? JSON.stringify(profile.emm) : null,
      JSON.stringify(profile.constraints), JSON.stringify(profile.output_schema),
      profile.anti_patterns, profile.signature_phrases, JSON.stringify(profile.display_metadata),
    ],
  );
  // pg: 插入成功 rowCount=1，冲突跳过 rowCount=0
  return (result.rowCount ?? result.rows.length) ? 'inserted' : 'skipped';
}
