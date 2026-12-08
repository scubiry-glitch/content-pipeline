// api/src/modules/content-library/ceoBridge/okrCoverage.ts
// A5.1 OKR 覆盖度计算与概念锚定桥（App 2 公开接口；CEO 严禁直查 content_* 表）
import type { ViewMeta } from '../../../kernel/contracts/index.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadKnowledgeProjection } from '../views/projection.js';

export type OkrCoverageStatus = 'covered' | 'weak' | 'uncovered';

export interface OkrKrConfig {
  id: string;
  objectiveId: string;
  objectiveTitle: string;
  title: string;
  owner?: string | null;
  anchorConceptIds: string[];
  anchorConceptNames?: string[];
  preferredLineKey?: string | null;
  minEvidenceCount?: number;
}

export interface OkrStorylineSnapshot {
  key: string;
  label: string;
  /** 故事线投影里没有主议题的线为 null（仍可经 subjectIds / groupIds 命中锚点） */
  topicId: string | null;
  subjectIds: string[];
  groupIds: string[];
  memberCount: number;
  signalScore5: number;
  signalTier: string;
  contentQualified: boolean;
  status: string;
  flags: string[];
}

export interface OkrMatchedLine {
  key: string;
  label: string;
  memberCount: number;
  signalScore5: number;
  signalTier: string;
  contentQualified: boolean;
  status: string;
  matchReason: 'preferred' | 'concept_anchor' | 'name_fallback';
}

export interface OkrKrCoverageItem {
  id: string;
  objectiveId: string;
  objectiveTitle: string;
  title: string;
  owner: string | null;
  anchorConcepts: Array<{ id: string; name: string }>;
  preferredLineKey: string | null;
  minEvidenceCount: number;
  coverageStatus: OkrCoverageStatus;
  needsEvidence: boolean;
  gapReason: string | null;
  totalMembers: number;
  qualifiedLines: number;
  maxSignalScore5: number;
  matchedLines: OkrMatchedLine[];
}

export interface OkrObjectiveCoverage {
  objectiveId: string;
  objectiveTitle: string;
  totalKrs: number;
  coveredKrs: number;
  weakKrs: number;
  uncoveredKrs: number;
  coveragePct: number;
  krs: OkrKrCoverageItem[];
}

export interface OkrCoverageSummary {
  totalObjectives: number;
  totalKrs: number;
  coveredKrs: number;
  weakKrs: number;
  uncoveredKrs: number;
  coveragePct: number;
  needsEvidenceCount: number;
}

export interface OkrCoverageReport {
  objectives: OkrObjectiveCoverage[];
  needsEvidenceKrs: OkrKrCoverageItem[];
  summary: OkrCoverageSummary;
}

export interface CeoOkrCoverageResponse extends OkrCoverageReport {
  availableLines: Array<{ key: string; label: string }>;
  meta: ViewMeta;
}

export interface ImportOkrConfigResult {
  total: number;
  inserted: number;
  updated: number;
  unchanged: number;
  anchoredCount: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeText(v: string): string {
  return v.trim().toLowerCase();
}

export function computeOkrCoverage(
  krs: readonly OkrKrConfig[],
  storylines: readonly OkrStorylineSnapshot[],
  conceptNamesById: ReadonlyMap<string, string> = new Map(),
): OkrCoverageReport {
  const lineByKey = new Map(storylines.map((l) => [l.key, l]));
  const objectivesMap = new Map<string, { objectiveId: string; objectiveTitle: string; krs: OkrKrCoverageItem[] }>();
  const allKrItems: OkrKrCoverageItem[] = [];

  for (const kr of krs) {
    const minEvidence = Math.max(1, kr.minEvidenceCount ?? 3);
    const anchorIds = [...new Set((kr.anchorConceptIds ?? []).filter(Boolean))];
    const anchorIdSet = new Set(anchorIds);
    const anchorNames = [...new Set((kr.anchorConceptNames ?? []).map((n) => n.trim()).filter(Boolean))];
    const matchedLines: OkrMatchedLine[] = [];
    const matchedKeys = new Set<string>();

    // 1. 优先匹配人工指定的故事线
    if (kr.preferredLineKey && lineByKey.has(kr.preferredLineKey)) {
      const line = lineByKey.get(kr.preferredLineKey)!;
      matchedKeys.add(line.key);
      matchedLines.push({
        key: line.key,
        label: line.label,
        memberCount: line.memberCount,
        signalScore5: line.signalScore5,
        signalTier: line.signalTier,
        contentQualified: line.contentQualified,
        status: line.status,
        matchReason: 'preferred',
      });
    }

    // 2. 通过锚定的内核概念 ID 匹配故事线（topicId / subjectIds / groupIds）
    if (anchorIdSet.size > 0) {
      for (const line of storylines) {
        if (matchedKeys.has(line.key)) continue;
        const hit =
          (line.topicId !== null && anchorIdSet.has(line.topicId)) ||
          line.subjectIds.some((id) => anchorIdSet.has(id)) ||
          line.groupIds.some((id) => anchorIdSet.has(id));
        if (hit) {
          matchedKeys.add(line.key);
          matchedLines.push({
            key: line.key,
            label: line.label,
            memberCount: line.memberCount,
            signalScore5: line.signalScore5,
            signalTier: line.signalTier,
            contentQualified: line.contentQualified,
            status: line.status,
            matchReason: 'concept_anchor',
          });
        }
      }
    }

    // 3. 若未通过 ID 命中且配置了概念名称，则做标题子串兜底匹配
    if (matchedLines.length === 0 && anchorNames.length > 0) {
      const loweredNames = anchorNames.map(normalizeText).filter(Boolean);
      for (const line of storylines) {
        if (matchedKeys.has(line.key)) continue;
        const lbl = normalizeText(line.label);
        if (loweredNames.some((n) => lbl.includes(n) || n.includes(lbl))) {
          matchedKeys.add(line.key);
          matchedLines.push({
            key: line.key,
            label: line.label,
            memberCount: line.memberCount,
            signalScore5: line.signalScore5,
            signalTier: line.signalTier,
            contentQualified: line.contentQualified,
            status: line.status,
            matchReason: 'name_fallback',
          });
        }
      }
    }

    matchedLines.sort(
      (a, b) =>
        Number(b.matchReason === 'preferred') - Number(a.matchReason === 'preferred') ||
        b.signalScore5 - a.signalScore5 ||
        b.memberCount - a.memberCount,
    );

    const totalMembers = matchedLines.reduce((acc, l) => acc + l.memberCount, 0);
    const qualifiedLines = matchedLines.filter((l) => l.contentQualified).length;
    const maxSignalScore5 = matchedLines.reduce((acc, l) => Math.max(acc, l.signalScore5), 0);

    let coverageStatus: OkrCoverageStatus;
    let gapReason: string | null = null;
    if (matchedLines.length === 0) {
      coverageStatus = 'uncovered';
      gapReason = anchorIds.length === 0 ? '未锚定概念且无匹配故事线' : '锚定概念下暂无匹配故事线与证据';
    } else if (totalMembers >= minEvidence && (qualifiedLines > 0 || maxSignalScore5 >= 3)) {
      coverageStatus = 'covered';
    } else {
      coverageStatus = 'weak';
      gapReason =
        totalMembers < minEvidence
          ? `证据偏薄（当前 ${totalMembers} 份成员，阈值 ${minEvidence} 份）`
          : '匹配故事线尚未达到内容达标标准或信号偏低';
    }

    const item: OkrKrCoverageItem = {
      id: kr.id,
      objectiveId: kr.objectiveId,
      objectiveTitle: kr.objectiveTitle,
      title: kr.title,
      owner: kr.owner ?? null,
      anchorConcepts: anchorIds.map((id) => ({ id, name: conceptNamesById.get(id) ?? id })),
      preferredLineKey: kr.preferredLineKey ?? null,
      minEvidenceCount: minEvidence,
      coverageStatus,
      needsEvidence: coverageStatus !== 'covered',
      gapReason,
      totalMembers,
      qualifiedLines,
      maxSignalScore5: Math.round(maxSignalScore5 * 100) / 100,
      matchedLines,
    };

    allKrItems.push(item);
    let obj = objectivesMap.get(kr.objectiveId);
    if (!obj) {
      obj = { objectiveId: kr.objectiveId, objectiveTitle: kr.objectiveTitle, krs: [] };
      objectivesMap.set(kr.objectiveId, obj);
    }
    obj.krs.push(item);
  }

  const objectives: OkrObjectiveCoverage[] = [...objectivesMap.values()].map((o) => {
    const totalKrs = o.krs.length;
    const coveredKrs = o.krs.filter((k) => k.coverageStatus === 'covered').length;
    const weakKrs = o.krs.filter((k) => k.coverageStatus === 'weak').length;
    const uncoveredKrs = o.krs.filter((k) => k.coverageStatus === 'uncovered').length;
    return {
      objectiveId: o.objectiveId,
      objectiveTitle: o.objectiveTitle,
      totalKrs,
      coveredKrs,
      weakKrs,
      uncoveredKrs,
      coveragePct: totalKrs > 0 ? Math.round((coveredKrs / totalKrs) * 100) : 0,
      krs: o.krs,
    };
  });

  const needsEvidenceKrs = allKrItems
    .filter((k) => k.needsEvidence)
    .sort((a, b) => {
      const rank = (s: OkrCoverageStatus) => (s === 'uncovered' ? 0 : s === 'weak' ? 1 : 2);
      return rank(a.coverageStatus) - rank(b.coverageStatus) || a.totalMembers - b.totalMembers || a.id.localeCompare(b.id);
    });

  const totalKrs = allKrItems.length;
  const coveredKrs = allKrItems.filter((k) => k.coverageStatus === 'covered').length;
  const weakKrs = allKrItems.filter((k) => k.coverageStatus === 'weak').length;
  const uncoveredKrs = allKrItems.filter((k) => k.coverageStatus === 'uncovered').length;

  return {
    objectives,
    needsEvidenceKrs,
    summary: {
      totalObjectives: objectives.length,
      totalKrs,
      coveredKrs,
      weakKrs,
      uncoveredKrs,
      coveragePct: totalKrs > 0 ? Math.round((coveredKrs / totalKrs) * 100) : 0,
      needsEvidenceCount: needsEvidenceKrs.length,
    },
  };
}

/** 幂等导入 OKR 配置到 content_dashboard_config (kind='okr')，自动按名称/别名解析内核概念 ID；两遍运行不变且保留人工 preferredLineKey */
export async function importOkrConfig(
  db: StorylineQueryClient,
  workspaceId: string,
  items: readonly OkrKrConfig[],
): Promise<ImportOkrConfigResult> {
  // 1. 加载工作区内内核注册表条目与别名，支持按名称自动锚定
  const validConceptIds = new Set<string>();
  const conceptIdByName = new Map<string, string>();
  try {
    const regRes = await db.query(
      `SELECT e.id::text AS id, e.name, a.alias
       FROM kernel_registry_entries e
       LEFT JOIN kernel_registry_aliases a
         ON a.workspace_id = e.workspace_id AND a.entry_id = e.id
       WHERE e.workspace_id = $1::uuid AND e.state IN ('confirmed', 'candidate')`,
      [workspaceId],
    );
    for (const r of regRes.rows as Array<{ id: string; name?: string; canonical_name?: string; alias?: string | null }>) {
      const label = r.name ?? r.canonical_name ?? '';
      validConceptIds.add(r.id);
      if (label) conceptIdByName.set(normalizeText(label), r.id);
      if (r.alias) conceptIdByName.set(normalizeText(r.alias), r.id);
    }
  } catch {
    /* 测试环境或表未初始化时安全降级 */
  }

  // 2. 读取已存在的 OKR 配置用于幂等对比和保留 preferredLineKey
  const existingMap = new Map<string, { data: Record<string, unknown>; entryId: string | null }>();
  try {
    const exRes = await db.query(
      `SELECT external_id, data, entry_id::text AS entry_id
       FROM content_dashboard_config
       WHERE workspace_id = $1::uuid AND kind = 'okr'`,
      [workspaceId],
    );
    for (const r of exRes.rows as Array<{ external_id: string; data: Record<string, unknown>; entry_id: string | null }>) {
      existingMap.set(String(r.external_id), { data: r.data ?? {}, entryId: r.entry_id ?? null });
    }
  } catch {
    /* ignore */
  }

  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  let anchoredCount = 0;

  for (const raw of items) {
    const id = raw.id.trim();
    if (!id) continue;

    const resolvedIds = new Set<string>((raw.anchorConceptIds ?? []).map((x) => x.trim()).filter(Boolean));
    for (const name of raw.anchorConceptNames ?? []) {
      const found = conceptIdByName.get(normalizeText(name));
      if (found) resolvedIds.add(found);
    }

    const anchorConceptIds = [...resolvedIds].sort();
    const anchorConceptNames = [...new Set((raw.anchorConceptNames ?? []).map((n) => n.trim()).filter(Boolean))].sort();
    const primaryEntryId =
      anchorConceptIds.find((cid) => UUID_RE.test(cid) && (validConceptIds.size === 0 || validConceptIds.has(cid))) ??
      null;
    if (anchorConceptIds.length > 0) anchoredCount++;

    const prev = existingMap.get(id);
    const preferredLineKey =
      raw.preferredLineKey !== undefined
        ? raw.preferredLineKey
        : typeof prev?.data?.preferredLineKey === 'string'
          ? prev.data.preferredLineKey
          : null;

    const normalizedData = {
      id,
      objectiveId: raw.objectiveId.trim(),
      objectiveTitle: raw.objectiveTitle.trim(),
      title: raw.title.trim(),
      owner: raw.owner?.trim() || null,
      anchorConceptIds,
      anchorConceptNames,
      preferredLineKey,
      minEvidenceCount: Math.max(1, raw.minEvidenceCount ?? 3),
    };

    const nextJson = JSON.stringify(normalizedData);
    const prevJson = prev ? JSON.stringify(prev.data) : null;
    if (prev && prevJson === nextJson && prev.entryId === primaryEntryId) {
      unchanged++;
      continue;
    }

    await db.query(
      `INSERT INTO content_dashboard_config (workspace_id, kind, external_id, data, entry_id)
       VALUES ($1::uuid, 'okr', $2, $3::jsonb, $4::uuid)
       ON CONFLICT (workspace_id, kind, external_id) DO UPDATE SET
         data = EXCLUDED.data,
         entry_id = EXCLUDED.entry_id`,
      [workspaceId, id, nextJson, primaryEntryId],
    );

    if (prev) updated++;
    else inserted++;
  }

  return {
    total: items.length,
    inserted,
    updated,
    unchanged,
    anchoredCount,
  };
}

/** 人工指定或清除某 KR 的首选故事线（同时兼容扁平 KR 行与 115 嵌套 Objective 行） */
export async function setOkrPreferredLine(
  db: StorylineQueryClient,
  workspaceId: string,
  krId: string,
  preferredLineKey: string | null,
): Promise<{ id: string; preferredLineKey: string | null } | null> {
  const trimmed = krId.trim();
  const res = await db.query(
    `UPDATE content_dashboard_config
     SET data = jsonb_set(data, '{preferredLineKey}', to_jsonb($3::text), true)
     WHERE workspace_id = $1::uuid AND kind = 'okr' AND external_id = $2
     RETURNING external_id, data`,
    [workspaceId, trimmed, preferredLineKey],
  );
  if (res.rows.length) {
    const row = res.rows[0] as { external_id: string; data: { preferredLineKey?: string | null } };
    return {
      id: String(row.external_id),
      preferredLineKey: row.data?.preferredLineKey ?? null,
    };
  }

  // 兼容 115 嵌套 Objective 行：在 data->'krs' 中查找目标 KR 并把偏好记录在 data->'preferredLines'
  const nestedRes = await db.query(
    `SELECT external_id, data
     FROM content_dashboard_config
     WHERE workspace_id = $1::uuid AND kind = 'okr'
       AND jsonb_typeof(data->'krs') = 'array'`,
    [workspaceId],
  );
  for (const row of nestedRes.rows as Array<{ external_id: string; data: Record<string, any> }>) {
    const krs: any[] = Array.isArray(row.data?.krs) ? row.data.krs : [];
    if (!krs.some((k) => String(k?.id ?? '') === trimmed)) continue;
    const preferredLines = { ...(row.data?.preferredLines ?? {}), [trimmed]: preferredLineKey };
    const nextData = { ...row.data, preferredLines };
    await db.query(
      `UPDATE content_dashboard_config
       SET data = $3::jsonb
       WHERE workspace_id = $1::uuid AND kind = 'okr' AND external_id = $2`,
      [workspaceId, row.external_id, JSON.stringify(nextData)],
    );
    return { id: trimmed, preferredLineKey };
  }
  return null;
}

/** 将 content_dashboard_config (kind='okr') 行展开为统一 OkrKrConfig 列表（兼容扁平 KR 与 115 嵌套 Objective+routeIds） */
export function expandDashboardOkrRows(
  okrRows: ReadonlyArray<{ external_id: string; data: Record<string, any>; entry_id: string | null }>,
  routeEntryById: ReadonlyMap<string, string>,
): OkrKrConfig[] {
  const krs: OkrKrConfig[] = [];
  for (const r of okrRows) {
    const d = r.data ?? {};
    if (Array.isArray(d.krs)) {
      const objId = String(d.id ?? r.external_id);
      const objTitle = d.groupTitle ? `[${d.groupTitle}] ${String(d.title ?? objId)}` : String(d.title ?? objId);
      const prefMap = (d.preferredLines && typeof d.preferredLines === 'object' ? d.preferredLines : {}) as Record<string, string | null>;
      for (const rawKr of d.krs) {
        if (!rawKr || typeof rawKr !== 'object') continue;
        const krId = String(rawKr.id ?? '').trim();
        if (!krId) continue;
        const routeIds: string[] = Array.isArray(rawKr.routeIds) ? rawKr.routeIds.map(String) : [];
        const anchorIds = new Set<string>(
          Array.isArray(rawKr.anchorConceptIds) ? rawKr.anchorConceptIds.map(String) : [],
        );
        for (const rid of routeIds) {
          const eid = routeEntryById.get(rid);
          if (eid) anchorIds.add(eid);
        }
        const preferred =
          typeof prefMap[krId] === 'string'
            ? prefMap[krId]
            : typeof rawKr.preferredLineKey === 'string'
              ? rawKr.preferredLineKey
              : null;
        krs.push({
          id: krId,
          objectiveId: objId,
          objectiveTitle: objTitle,
          title: String(rawKr.title ?? krId),
          owner: typeof rawKr.owner === 'string' ? rawKr.owner : null,
          anchorConceptIds: [...anchorIds],
          anchorConceptNames: [String(rawKr.title ?? '')].filter(Boolean),
          preferredLineKey: preferred,
          minEvidenceCount: typeof rawKr.minEvidenceCount === 'number' ? rawKr.minEvidenceCount : 3,
        });
      }
      continue;
    }

    const ids: string[] = Array.isArray(d.anchorConceptIds) ? d.anchorConceptIds.map(String) : [];
    if (r.entry_id && !ids.includes(r.entry_id)) ids.unshift(r.entry_id);
    krs.push({
      id: String(d.id ?? r.external_id),
      objectiveId: String(d.objectiveId ?? 'O1'),
      objectiveTitle: String(d.objectiveTitle ?? '未命名目标'),
      title: String(d.title ?? r.external_id),
      owner: typeof d.owner === 'string' ? d.owner : null,
      anchorConceptIds: ids,
      anchorConceptNames: Array.isArray(d.anchorConceptNames) ? d.anchorConceptNames.map(String) : [],
      preferredLineKey: typeof d.preferredLineKey === 'string' ? d.preferredLineKey : null,
      minEvidenceCount: typeof d.minEvidenceCount === 'number' ? d.minEvidenceCount : 3,
    });
  }
  return krs;
}

/** App 2 公开只读桥：读取当前工作区 OKR 覆盖度报告 */
export async function readCeoOkrCoverage(
  db: StorylineQueryClient,
  workspaceId: string,
  opts: { scopeId?: string | null } = {},
): Promise<CeoOkrCoverageResponse> {
  const projection = await loadKnowledgeProjection(db, workspaceId, opts.scopeId ?? null);

  let krs: OkrKrConfig[] = [];
  try {
    const [cfgRes, routeRes] = await Promise.all([
      db.query(
        `SELECT external_id, data, entry_id::text AS entry_id
         FROM content_dashboard_config
         WHERE workspace_id = $1::uuid AND kind = 'okr'
         ORDER BY external_id`,
        [workspaceId],
      ),
      db.query(
        `SELECT external_id, entry_id::text AS entry_id
         FROM content_dashboard_config
         WHERE workspace_id = $1::uuid AND kind = 'route' AND entry_id IS NOT NULL`,
        [workspaceId],
      ),
    ]);
    const routeEntryById = new Map<string, string>();
    for (const r of routeRes.rows as Array<{ external_id: string; entry_id: string | null }>) {
      if (r.entry_id) routeEntryById.set(String(r.external_id), r.entry_id);
    }
    krs = expandDashboardOkrRows(
      cfgRes.rows as Array<{ external_id: string; data: Record<string, any>; entry_id: string | null }>,
      routeEntryById,
    );
  } catch {
    /* safe fallback */
  }

  const conceptNamesById = new Map<string, string>();
  for (const s of projection.subjects) conceptNamesById.set(s.id, s.name);
  for (const d of projection.domains) conceptNamesById.set(d.id, d.name);

  try {
    const regRes = await db.query(
      `SELECT id::text AS id, name FROM kernel_registry_entries WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    for (const r of regRes.rows as Array<{ id: string; name: string }>) {
      conceptNamesById.set(r.id, r.name);
    }
  } catch {
    /* safe fallback */
  }

  const storylines: OkrStorylineSnapshot[] = projection.lines.map((l) => ({
    key: l.key,
    label: l.label,
    topicId: l.topicId,
    subjectIds: l.subjectIds,
    groupIds: l.groupIds,
    memberCount: l.memberCount,
    signalScore5: l.signal.score5,
    signalTier: l.signal.tier,
    contentQualified: l.content.qualified,
    status: l.status,
    flags: l.flags,
  }));

  const report = computeOkrCoverage(krs, storylines, conceptNamesById);
  return {
    ...report,
    availableLines: storylines.map((l) => ({ key: l.key, label: l.label })),
    meta: projection.meta(projection.nodes),
  };
}
