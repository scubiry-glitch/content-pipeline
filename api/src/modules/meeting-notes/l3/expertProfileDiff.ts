// api/src/modules/meeting-notes/l3/expertProfileDiff.ts
// 专家档案更新时的字段级对比与逐项保留合并（支持新建直接写入、更新按项选择保留旧版/采用新版）。

export type ExpertDiffChoice = 'old' | 'new';

export const EXPERT_DIFF_FIELD_KEYS = [
  'domain',
  'profile',
  'philosophy',
  'persona_core',
  'cognition',
  'voice_bounds',
  'method',
  'emm',
  'rubrics',
  'signature_phrases',
  'anti_patterns',
] as const;

export type ExpertDiffFieldKey = (typeof EXPERT_DIFF_FIELD_KEYS)[number];
export type ExpertFieldChoices = Partial<Record<ExpertDiffFieldKey, ExpertDiffChoice>>;

export interface ExpertProfileFields {
  name: string;
  domain: string[];
  persona: Record<string, unknown>;
  method: Record<string, unknown>;
  emm: {
    critical_factors: string[];
    factor_hierarchy: Record<string, number>;
    veto_rules: string[];
  };
  output_schema: {
    format: string;
    sections: unknown[];
    rubrics: Array<{ dimension: string; levels: unknown[] }>;
  };
  signature_phrases: string[];
  anti_patterns: string[];
  display_metadata: Record<string, unknown>;
}

function asObj(v: unknown): Record<string, unknown> {
  if (typeof v === 'string' && v.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(v);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch { /* ignore invalid json */ }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** 将数据库里已有的 expert_profiles 行规整为统一结构，供前端 diff 和后端按项合并 */
export function normalizeExistingExpertFields(row: Record<string, unknown>): ExpertProfileFields {
  const emmRaw = asObj(row.emm);
  const osRaw = asObj(row.output_schema);
  const fhRaw = asObj(emmRaw.factor_hierarchy);
  const factorHierarchy: Record<string, number> = {};
  for (const [k, v] of Object.entries(fhRaw)) {
    const n = Number(v);
    if (Number.isFinite(n)) factorHierarchy[k] = n;
  }
  const rubrics = Array.isArray(osRaw.rubrics)
    ? osRaw.rubrics
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && typeof (r as Record<string, unknown>).dimension === 'string'))
        .map((r) => ({
          dimension: String(r.dimension),
          levels: Array.isArray(r.levels) ? r.levels : [],
        }))
    : [];

  return {
    name: typeof row.name === 'string' ? row.name : '',
    domain: asStrArr(row.domain),
    persona: asObj(row.persona),
    method: asObj(row.method),
    emm: {
      critical_factors: asStrArr(emmRaw.critical_factors),
      factor_hierarchy: factorHierarchy,
      veto_rules: asStrArr(emmRaw.veto_rules),
    },
    output_schema: {
      format: typeof osRaw.format === 'string' ? osRaw.format : 'markdown',
      sections: Array.isArray(osRaw.sections) ? osRaw.sections : [],
      rubrics,
    },
    signature_phrases: asStrArr(row.signature_phrases),
    anti_patterns: asStrArr(row.anti_patterns),
    display_metadata: asObj(row.display_metadata),
  };
}

/** 按用户逐项选择（'old' 保留旧版 / 'new' 采用新版）合并已有专家档案与新生成档案 */
export function mergeExpertProfileFields(
  existing: ExpertProfileFields | null,
  incoming: ExpertProfileFields,
  fieldChoices?: ExpertFieldChoices | null,
): ExpertProfileFields {
  if (!existing || !fieldChoices) return incoming;

  const pick = (key: ExpertDiffFieldKey): ExpertDiffChoice =>
    fieldChoices[key] === 'old' ? 'old' : 'new';

  const oldPersona = asObj(existing.persona);
  const newPersona = asObj(incoming.persona);
  const persona: Record<string, unknown> = {
    ...(pick('persona_core') === 'old' ? oldPersona : newPersona),
    style: pick('persona_core') === 'old' ? (oldPersona.style ?? '') : (newPersona.style ?? ''),
    tone: pick('persona_core') === 'old' ? (oldPersona.tone ?? '') : (newPersona.tone ?? ''),
    bias: pick('persona_core') === 'old' ? (oldPersona.bias ?? []) : (newPersona.bias ?? []),
    cognition: pick('cognition') === 'old' ? oldPersona.cognition : newPersona.cognition,
    voice: pick('voice_bounds') === 'old' ? oldPersona.voice : newPersona.voice,
    blindSpots: pick('voice_bounds') === 'old' ? oldPersona.blindSpots : newPersona.blindSpots,
  };

  const oldDm = asObj(existing.display_metadata);
  const newDm = asObj(incoming.display_metadata);
  const display_metadata: Record<string, unknown> = {
    ...oldDm,
    ...newDm,
    profile: pick('profile') === 'old' ? (oldDm.profile ?? newDm.profile) : newDm.profile,
    philosophy: pick('philosophy') === 'old' ? (oldDm.philosophy ?? newDm.philosophy) : newDm.philosophy,
  };

  const output_schema = pick('rubrics') === 'old'
    ? {
        ...incoming.output_schema,
        rubrics: existing.output_schema.rubrics,
      }
    : incoming.output_schema;

  return {
    name: incoming.name || existing.name,
    domain: pick('domain') === 'old' ? existing.domain : incoming.domain,
    persona,
    method: pick('method') === 'old' ? existing.method : incoming.method,
    emm: pick('emm') === 'old' ? existing.emm : incoming.emm,
    output_schema,
    signature_phrases: pick('signature_phrases') === 'old' ? existing.signature_phrases : incoming.signature_phrases,
    anti_patterns: pick('anti_patterns') === 'old' ? existing.anti_patterns : incoming.anti_patterns,
    display_metadata,
  };
}
