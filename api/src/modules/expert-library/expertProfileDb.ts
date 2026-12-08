// ExpertProfile ↔ expert_profiles 表（与 dbRowToProfile 互逆，供 UPSERT 脚本使用）

import type { ExpertProfile, ExpertLibraryDeps } from './types.js';

export function assertExpertProfile(data: unknown): data is ExpertProfile {
  if (!data || typeof data !== 'object') return false;
  const p = data as ExpertProfile;
  if (typeof p.expert_id !== 'string' || typeof p.name !== 'string') return false;
  if (!Array.isArray(p.domain)) return false;
  if (!p.persona || typeof p.persona.style !== 'string' || typeof p.persona.tone !== 'string') return false;
  if (!Array.isArray(p.persona.bias)) return false;
  if (!p.method || !Array.isArray(p.method.frameworks) || typeof p.method.reasoning !== 'string') return false;
  if (!Array.isArray(p.method.analysis_steps)) return false;
  if (!p.constraints || typeof p.constraints.must_conclude !== 'boolean') return false;
  if (!p.output_schema || typeof p.output_schema.format !== 'string' || !Array.isArray(p.output_schema.sections)) return false;
  if (!Array.isArray(p.anti_patterns) || !Array.isArray(p.signature_phrases)) return false;

  if (p.emm) {
    const h = p.emm.factor_hierarchy;
    if (!h || typeof h !== 'object') return false;
    const sum = Object.values(h).reduce((a, v) => a + (typeof v === 'number' ? v : 0), 0);
    if (Math.abs(sum - 1) > 0.02) return false;
  }
  return true;
}

/**
 * 更新专家的 EMM factor_hierarchy 权重（数据库持久化）
 */
export async function updateExpertWeights(
  expertId: string,
  newWeights: Record<string, number>,
  deps: ExpertLibraryDeps
): Promise<void> {
  await deps.db.query(
    `UPDATE expert_profiles
     SET emm = jsonb_set(COALESCE(emm, '{}'), '{factor_hierarchy}', $1::jsonb),
         updated_at = NOW()
     WHERE expert_id = $2`,
    [JSON.stringify(newWeights), expertId]
  );
}

/** 供 node-pg 写入 JSONB / text[] */
export function expertProfileToDbParams(p: ExpertProfile) {
  return {
    expert_id: p.expert_id,
    name: p.name,
    domain: p.domain,
    persona: p.persona,
    method: p.method,
    emm: p.emm ?? null,
    constraints_config: p.constraints,
    output_schema: p.output_schema,
    anti_patterns: p.anti_patterns,
    signature_phrases: p.signature_phrases,
  };
}

/** Tolerate historical JSON fields stored as strings. */
function coerceJsonObject(val: unknown): Record<string, unknown> {
  if (val == null) return {};
  if (typeof val === 'object' && !Array.isArray(val)) return val as Record<string, unknown>;
  if (typeof val === 'string') {
    try {
      const p = JSON.parse(val);
      return typeof p === 'object' && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** Display the same stored profile in the catalog and text-matching views. */
export function expertDisplayProfile(row: any) {
  const dm = coerceJsonObject(row.display_metadata);
  const persona = coerceJsonObject(row.persona);
  const method = coerceJsonObject(row.method);
  const emm = coerceJsonObject(row.emm);

  // dm.philosophy 在旧档案里可能只存了部分字段（只有 core 没有 quotes）
  // 这里逐字段兜底，避免 UI 端 .length / .map 直接炸
  const dmPhilosophy =
    dm.philosophy && typeof dm.philosophy === 'object' ? (dm.philosophy as any) : {};
  const philosophy = {
    core: Array.isArray(dmPhilosophy.core)
      ? dmPhilosophy.core
      : Array.isArray(persona.bias)
        ? persona.bias
        : [],
    quotes: Array.isArray(dmPhilosophy.quotes)
      ? dmPhilosophy.quotes
      : Array.isArray(row.signature_phrases)
        ? row.signature_phrases
        : [],
  };
  return {
    id: row.expert_id,
    name: row.name,
    code: dm.code || row.expert_id,
    level: dm.level || (row.expert_id.startsWith('S-') ? 'senior' : 'domain'),
    domainCode: dm.domainCode || row.expert_id.split('-')[0],
    domainName: dm.domainName || (Array.isArray(row.domain) ? row.domain[0] : ''),
    profile: dm.profile || {
      title: persona.tone || '',
      background: persona.tone || '',
      personality: persona.style || '',
    },
    philosophy,
    achievements: Array.isArray(dm.achievements) ? dm.achievements : [],
    reviewDimensions: Array.isArray(dm.reviewDimensions)
      ? dm.reviewDimensions
      : Array.isArray(emm?.critical_factors)
        ? emm.critical_factors
        : [],
    status: dm.status || 'active',
    totalReviews: dm.totalReviews || 0,
    acceptanceRate: dm.acceptanceRate || 0,
    avgResponseTime: dm.avgResponseTime || 0,
    angle: dm.angle || undefined,
  };
}

export function dbRowToProfile(row: any): ExpertProfile {
  return {
    expert_id: row.expert_id,
    name: row.name,
    domain: row.domain || [],
    persona: row.persona || { style: '', tone: '', bias: [] },
    method: row.method || { frameworks: [], reasoning: '', analysis_steps: [] },
    emm: row.emm || undefined,
    constraints: row.constraints_config || { must_conclude: true, allow_assumption: false },
    output_schema: row.output_schema || { format: 'structured_report', sections: [] },
    anti_patterns: row.anti_patterns || [],
    signature_phrases: row.signature_phrases || [],
  };
}
