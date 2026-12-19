// webapp/src/apps/knowledge/graphModel.ts
// A3.3 知识图谱树 + 8 类生长诊断模型（与后端 diagnostics.ts / projection.ts 对齐）

export type DiagnosticFlag =
  | 'new'
  | 'active'
  | 'stable'
  | 'dirty'
  | 'split_review'
  | 'anchor_candidate'
  | 'archived'
  | 'okr_candidate';

export interface DiagnosticDef {
  key: DiagnosticFlag;
  label: string;
  description: string;
  tone: 'info' | 'ok' | 'muted' | 'warn' | 'accent';
}

export const DIAGNOSTIC_LIST: readonly DiagnosticDef[] = [
  { key: 'new', label: '新芽', description: '无路由且证据 ≤ 2 条的新出现故事线', tone: 'info' },
  { key: 'active', label: '活跃', description: '近 14 天有新证据落入的正常故事线', tone: 'ok' },
  { key: 'stable', label: '稳定', description: '已成型且近期无异动的故事线', tone: 'muted' },
  { key: 'dirty', label: '脏归属', description: '缺少主体/确认议题或与路由归属不一致', tone: 'warn' },
  { key: 'split_review', label: '疑似分裂', description: '存在同主体相似议题的姐妹线待合并复核', tone: 'warn' },
  { key: 'anchor_candidate', label: '强候选', description: '尚无固定路由但信号已达高档的候选主线', tone: 'accent' },
  { key: 'archived', label: '已归档', description: '已归档沉淀的故事线', tone: 'muted' },
  { key: 'okr_candidate', label: '可升级 OKR', description: '命中 OKR 锚点且证据充足的故事线', tone: 'accent' },
];

export const DIAGNOSTIC_BY_KEY: Record<DiagnosticFlag, DiagnosticDef> = Object.fromEntries(
  DIAGNOSTIC_LIST.map((d) => [d.key, d]),
) as Record<DiagnosticFlag, DiagnosticDef>;

export interface GraphDomain {
  id: string;
  name: string;
  subjectIds: string[];
}

export interface GraphSubject {
  id: string;
  name: string;
}

export interface GraphTopic {
  id: string;
  label: string;
}

export interface GraphGroup {
  id: string;
  name: string;
  axis?: string;
  lines?: string[];
}

export interface GraphLineSummary {
  key: string;
  label: string;
  subjectIds: string[];
  topicId: string | null;
  fixed: boolean;
  facet: string | null;
  groupIds: string[];
  memberCount: number;
  status: DiagnosticFlag;
  flags: DiagnosticFlag[];
  signal: { count: number; high: number; score5: number; tier: 'high' | 'mid' | 'low' };
  content: { qualified: boolean; reasons: string[] };
}

export interface KnowledgeGraphData {
  indexChoices?:Record<string,{indexed:boolean;reason:string}>;
  canIndex?:boolean;
  domains: GraphDomain[];
  subjects: GraphSubject[];
  topics: GraphTopic[];
  groups: GraphGroup[];
  lines: GraphLineSummary[];
  diagnostics: Record<DiagnosticFlag, number>;
  reviewCount: number;
}

export interface GraphTreeSubjectNode {
  id: string;
  name: string;
  unassigned?: boolean;
  lines: GraphLineSummary[];
}

export interface GraphTreeDomainNode {
  id: string;
  name: string;
  unassigned?: boolean;
  subjects: GraphTreeSubjectNode[];
  lineCount: number;
}

export interface KnowledgeGraphTree {
  domains: GraphTreeDomainNode[];
  totalLines: number;
}

export function buildKnowledgeGraphTree(
  data: KnowledgeGraphData,
  filter: { diagnostic: DiagnosticFlag | 'all'; query: string },
): KnowledgeGraphTree {
  const kw = filter.query.trim().toLowerCase();
  const subjectById = new Map(data.subjects.map((s) => [s.id, s]));

  const visibleLines = data.lines.filter((line) => {
    if (filter.diagnostic !== 'all' && !line.flags.includes(filter.diagnostic)) return false;
    if (!kw) return true;
    const subjNames = line.subjectIds.map((id) => subjectById.get(id)?.name ?? '').join(' ');
    return (
      line.label.toLowerCase().includes(kw) ||
      line.key.toLowerCase().includes(kw) ||
      subjNames.toLowerCase().includes(kw)
    );
  });

  const linesBySubject = new Map<string, GraphLineSummary[]>();
  const orphanLines: GraphLineSummary[] = [];

  for (const line of visibleLines) {
    if (!line.subjectIds.length) {
      orphanLines.push(line);
      continue;
    }
    for (const sid of line.subjectIds) {
      const list = linesBySubject.get(sid) ?? [];
      list.push(line);
      linesBySubject.set(sid, list);
    }
  }

  const assignedSubjectIds = new Set<string>();
  const domainNodes: GraphTreeDomainNode[] = [];

  for (const d of data.domains) {
    const subjNodes: GraphTreeSubjectNode[] = [];
    for (const sid of d.subjectIds) {
      assignedSubjectIds.add(sid);
      const subj = subjectById.get(sid);
      const lines = linesBySubject.get(sid) ?? [];
      if (!subj || !lines.length) continue;
      subjNodes.push({
        id: subj.id,
        name: subj.name,
        lines: [...lines].sort((a, b) => b.memberCount - a.memberCount || a.label.localeCompare(b.label, 'zh')),
      });
    }
    if (subjNodes.length) {
      domainNodes.push({
        id: d.id,
        name: d.name,
        subjects: subjNodes,
        lineCount: subjNodes.reduce((n, s) => n + s.lines.length, 0),
      });
    }
  }

  const unassignedSubjects: GraphTreeSubjectNode[] = [];
  for (const s of data.subjects) {
    if (assignedSubjectIds.has(s.id)) continue;
    const lines = linesBySubject.get(s.id) ?? [];
    if (!lines.length) continue;
    unassignedSubjects.push({
      id: s.id,
      name: s.name,
      lines: [...lines].sort((a, b) => b.memberCount - a.memberCount || a.label.localeCompare(b.label, 'zh')),
    });
  }
  if (orphanLines.length) {
    unassignedSubjects.push({
      id: '__unassigned_subject__',
      name: '未归属主体',
      unassigned: true,
      lines: orphanLines,
    });
  }
  if (unassignedSubjects.length) {
    domainNodes.push({
      id: '__unassigned_domain__',
      name: '未归属领域',
      unassigned: true,
      subjects: unassignedSubjects,
      lineCount: unassignedSubjects.reduce((n, s) => n + s.lines.length, 0),
    });
  }

  return { domains: domainNodes, totalLines: visibleLines.length };
}
