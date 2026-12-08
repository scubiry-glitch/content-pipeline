// matrix/capabilityMatrix.ts — 能力 × 项目透视矩阵（ADR-006 P4.5）
//
// 行：taxonomy 的 capability（按 domain 分组）；挂在 concept 上的文档归入其父 capability。
// 列：项目 = App 1 的 project scope ∪ 文档 facet program 值；同名（忽略大小写与空白）合并为同一列。
// 单元格：同时属于该能力与该项目的文档。会议素材经 mn_scope_members 归入项目，其他文档经 program facet。
// 空洞（count = 0）供 P5.3 的 CEO 矩阵空洞使用。

import type { DatabaseAdapter } from '../types.js';

export interface MatrixNode { id: string; kind: 'domain' | 'capability' | 'concept'; name: string; parent_id: string | null }
export interface MatrixScope { id: string; name: string }
export interface MatrixFacet { asset_id: string; value: string }
export interface MatrixScopeMember { scope_id: string; meeting_id: string }
export interface MatrixLink { asset_id: string; node_id: string }
export interface MatrixAsset { id: string; title: string | null; is_meeting: boolean }

export interface MatrixProject {
  key: string;
  label: string;
  scopeId: string | null;
  source: 'scope' | 'facet' | 'both';
}

export interface MatrixCell {
  projectKey: string;
  documentCount: number;
  meetingCount: number;
  assetIds: string[];
}

export interface MatrixRow {
  capabilityId: string;
  capabilityName: string;
  domainId: string | null;
  domainName: string | null;
  total: number;
  cells: MatrixCell[];
}

export interface CapabilityMatrix {
  projects: MatrixProject[];
  rows: MatrixRow[];
  holes: number;
  untaggedDocuments: number;
}

export function projectNameKey(name: string): string {
  return String(name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 纯函数组装（供快照测试）；输出顺序完全确定。 */
export function assembleMatrix(input: {
  nodes: MatrixNode[];
  scopes: MatrixScope[];
  facets: MatrixFacet[];
  scopeMembers: MatrixScopeMember[];
  links: MatrixLink[];
  assets: MatrixAsset[];
}): CapabilityMatrix {
  const nodeById = new Map(input.nodes.map((n) => [n.id, n]));
  const capabilityOf = (nodeId: string): string | null => {
    const n = nodeById.get(nodeId);
    if (!n) return null;
    if (n.kind === 'capability') return n.id;
    if (n.kind === 'concept' && n.parent_id && nodeById.get(n.parent_id)?.kind === 'capability') return n.parent_id;
    return null;
  };

  // 项目列
  const projects = new Map<string, MatrixProject>();
  const keyByName = new Map<string, string>();
  for (const s of input.scopes) {
    const key = `scope:${s.id}`;
    projects.set(key, { key, label: s.name, scopeId: s.id, source: 'scope' });
    const nk = projectNameKey(s.name);
    if (!keyByName.has(nk)) keyByName.set(nk, key);
  }
  for (const f of input.facets) {
    const nk = projectNameKey(f.value);
    if (!nk) continue;
    const existing = keyByName.get(nk);
    if (existing) {
      const p = projects.get(existing)!;
      if (p.source === 'scope') p.source = 'both';
      continue;
    }
    const key = `program:${nk}`;
    keyByName.set(nk, key);
    projects.set(key, { key, label: f.value.trim(), scopeId: null, source: 'facet' });
  }

  // 文档 → 项目
  const docProjects = new Map<string, Set<string>>();
  const addDocProject = (assetId: string, key: string) => {
    const set = docProjects.get(assetId) ?? new Set<string>();
    set.add(key);
    docProjects.set(assetId, set);
  };
  for (const m of input.scopeMembers) {
    if (projects.has(`scope:${m.scope_id}`)) addDocProject(m.meeting_id, `scope:${m.scope_id}`);
  }
  for (const f of input.facets) {
    const key = keyByName.get(projectNameKey(f.value));
    if (key) addDocProject(f.asset_id, key);
  }

  // 文档 → 能力
  const docCapabilities = new Map<string, Set<string>>();
  for (const l of input.links) {
    const cap = capabilityOf(l.node_id);
    if (!cap) continue;
    const set = docCapabilities.get(l.asset_id) ?? new Set<string>();
    set.add(cap);
    docCapabilities.set(l.asset_id, set);
  }
  const isMeeting = new Map(input.assets.map((a) => [a.id, a.is_meeting]));

  const orderedProjects = [...projects.values()].sort((a, b) => byText(a.label, b.label) || byText(a.key, b.key));
  const capabilities = input.nodes
    .filter((n) => n.kind === 'capability')
    .map((c) => {
      const domain = c.parent_id ? nodeById.get(c.parent_id) ?? null : null;
      return { c, domain };
    })
    .sort((a, b) => byText(a.domain?.name ?? '', b.domain?.name ?? '') || byText(a.c.name, b.c.name) || byText(a.c.id, b.c.id));

  let holes = 0;
  const rows: MatrixRow[] = capabilities.map(({ c, domain }) => {
    const docs = [...docCapabilities.entries()].filter(([, caps]) => caps.has(c.id)).map(([id]) => id).sort(byText);
    const cells = orderedProjects.map((p) => {
      const ids = docs.filter((d) => docProjects.get(d)?.has(p.key));
      if (ids.length === 0) holes++;
      return {
        projectKey: p.key,
        documentCount: ids.length,
        meetingCount: ids.filter((d) => isMeeting.get(d)).length,
        assetIds: ids.slice(0, 20),
      };
    });
    return {
      capabilityId: c.id,
      capabilityName: c.name,
      domainId: domain?.id ?? null,
      domainName: domain?.name ?? null,
      total: docs.length,
      cells,
    };
  });

  const taggedDocs = new Set(docCapabilities.keys());
  const untaggedDocuments = [...docProjects.keys()].filter((d) => !taggedDocs.has(d)).length;
  return { projects: orderedProjects, rows, holes, untaggedDocuments };
}

/** 读取当前工作区数据并组装矩阵（所有查询显式按 workspace_id 过滤）。 */
export async function buildCapabilityMatrix(db: DatabaseAdapter, ws: string): Promise<CapabilityMatrix> {
  const [nodes, scopes, facets, scopeMembers, links] = await Promise.all([
    db.query(`SELECT id::text, kind, name, parent_id::text FROM v_content_registry_taxonomy WHERE workspace_id = $1`, [ws]),
    db.query(`SELECT id::text, name FROM mn_scopes WHERE workspace_id = $1 AND kind = 'project'
               AND COALESCE(status, 'active') <> 'archived'`, [ws]),
    db.query(`SELECT asset_id, value FROM content_document_facets WHERE workspace_id = $1 AND kind = 'program'`, [ws]),
    db.query(`SELECT m.scope_id::text, m.meeting_id::text FROM mn_scope_members m
                JOIN mn_scopes s ON s.id = m.scope_id
               WHERE s.workspace_id = $1 AND s.kind = 'project'`, [ws]),
    db.query(`SELECT asset_id, node_id::text FROM content_document_capabilities WHERE workspace_id = $1`, [ws]),
  ]);
  const assetIds = [...new Set(links.rows.map((l: any) => String(l.asset_id)))];
  const assets = assetIds.length
    ? (await db.query(
        `SELECT a.id, a.title, EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id) AS is_meeting
           FROM assets a WHERE a.workspace_id = $1 AND a.id = ANY($2::text[])`, [ws, assetIds],
      )).rows
    : [];
  return assembleMatrix({
    nodes: nodes.rows as MatrixNode[],
    scopes: scopes.rows as MatrixScope[],
    facets: facets.rows as MatrixFacet[],
    scopeMembers: scopeMembers.rows as MatrixScopeMember[],
    links: links.rows as MatrixLink[],
    assets: assets as MatrixAsset[],
  });
}

/** 单元格下钻：返回文档标题与是否会议，供前端深链。 */
export async function listCellDocuments(db: DatabaseAdapter, ws: string, assetIds: string[]) {
  if (assetIds.length === 0) return [];
  return (await db.query(
    `SELECT a.id, a.title, a.created_at,
            EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id) AS is_meeting
       FROM assets a WHERE a.workspace_id = $1 AND a.id = ANY($2::text[])
      ORDER BY a.created_at DESC, a.id`, [ws, assetIds],
  )).rows;
}

export async function linkDocumentCapability(db: DatabaseAdapter, ws: string, assetId: string, nodeId: string) {
  const r = await db.query(
    `INSERT INTO content_document_capabilities (workspace_id, asset_id, node_id)
     SELECT $1, $2, n.id FROM v_content_registry_taxonomy n
      WHERE n.workspace_id = $1 AND n.id = $3 AND n.kind IN ('capability', 'concept')
     ON CONFLICT DO NOTHING
     RETURNING asset_id, node_id::text`, [ws, assetId, nodeId],
  );
  if (r.rows[0]) return r.rows[0];
  const exists = await db.query(
    `SELECT asset_id, node_id::text FROM content_document_capabilities WHERE workspace_id=$1 AND asset_id=$2 AND node_id=$3`,
    [ws, assetId, nodeId],
  );
  return exists.rows[0];
}

export async function unlinkDocumentCapability(db: DatabaseAdapter, ws: string, assetId: string, nodeId: string) {
  return (await db.query(
    `DELETE FROM content_document_capabilities WHERE workspace_id=$1 AND asset_id=$2 AND node_id=$3
     RETURNING asset_id, node_id::text`, [ws, assetId, nodeId],
  )).rows[0];
}
