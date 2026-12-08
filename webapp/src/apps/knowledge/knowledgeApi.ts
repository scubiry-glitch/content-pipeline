// webapp/src/apps/knowledge/knowledgeApi.ts
// App 2 知识应用客户端（ADR-006 P4.5）：能力 × 项目矩阵。

import { API_KEY, BASE_URL } from '../../api/client';
import type { ViewMeta } from '../../shared/viewMeta';
import type { KnowledgePivotData, KnowledgeSourceKind, PivotDimension } from './pivotModel';

export interface KnowledgeViewResponse<T> {
  data: T;
  meta: ViewMeta;
}

export interface MatrixProject { key: string; label: string; scopeId: string | null; source: 'scope' | 'facet' | 'both' }
export interface MatrixCell { projectKey: string; documentCount: number; meetingCount: number; assetIds: string[] }
export interface MatrixRow {
  capabilityId: string; capabilityName: string; domainId: string | null; domainName: string | null;
  total: number; cells: MatrixCell[];
}
export interface CapabilityMatrix { projects: MatrixProject[]; rows: MatrixRow[]; holes: number; untaggedDocuments: number }
export interface CellDocument { id: string; title: string | null; created_at: string; is_meeting: boolean }

function headers(): Record<string, string> {
  const h: Record<string, string> = {};
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    else if (API_KEY) h['X-API-Key'] = API_KEY;
  } catch {
    if (API_KEY) h['X-API-Key'] = API_KEY;
  }
  return h;
}

export interface QcDimensionDef { key: string; label: string; app: 'app1' | 'app2'; direction: 'higher' | 'lower'; ok: number; warn: number; unit: 'ratio' | 'hours'; describe: string }
export interface QcDimensionResult { key: string; label: string; app: 'app1' | 'app2'; value: number | null; score: number | null; status: 'ok' | 'warn' | 'fail' | 'na'; raw: { num?: number; den?: number; value?: number | null } }
export interface QcDay { day: string; overall: number | null; status: 'ok' | 'warn' | 'fail' | 'na'; dimensions: QcDimensionResult[]; computed_at: string }

async function request<T>(fullPath: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const base = BASE_URL.replace(/\/$/, '');
  const res = await fetch(`${base}${fullPath}`, { method, credentials: 'include', headers: headers() });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json())?.message || msg; } catch { /* ignore */ }
    throw new Error(`${res.status}: ${msg}`);
  }
  return res.json() as Promise<T>;
}

function get<T>(path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  return request<T>(`/content-library${path}`, method);
}

export const knowledgeApi = {
  getPivot(params: {
    row: PivotDimension;
    col: PivotDimension;
    source?: KnowledgeSourceKind;
    scopeId?: string;
  }) {
    const q = new URLSearchParams({ row: params.row, col: params.col });
    if (params.source) q.set('source', params.source);
    if (params.scopeId) q.set('scopeId', params.scopeId);
    return request<KnowledgeViewResponse<KnowledgePivotData>>(`/knowledge/pivot?${q}`);
  },
  getCapabilityMatrix() {
    return get<CapabilityMatrix>('/matrix/capability-project');
  },
  getQcDaily(days = 14) {
    return get<{ dimensions: QcDimensionDef[]; days: QcDay[] }>(`/qc/daily?days=${days}`);
  },
  runQc() {
    return get<QcDay>('/qc/run', 'POST');
  },
  getCell(capabilityId: string, projectKey: string) {
    const q = new URLSearchParams({ capabilityId, projectKey });
    return get<MatrixCell & { documents: CellDocument[] }>(`/matrix/cell?${q}`);
  },
};
