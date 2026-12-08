// webapp/src/apps/knowledge/knowledgeApi.ts
// App 2 知识应用客户端。

import { API_KEY, BASE_URL } from '../../api/client';
import type { ViewMeta } from '../../shared/viewMeta';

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

export interface QcDimensionDef { key: string; label: string; app: 'app1' | 'app2' | 'app3'; direction: 'higher' | 'lower'; ok: number; warn: number; unit: 'ratio' | 'hours' | 'count'; describe: string }
export interface QcDimensionResult { key: string; label: string; app: 'app1' | 'app2' | 'app3'; value: number | null; score: number | null; status: 'ok' | 'warn' | 'fail' | 'na'; raw: { num?: number; den?: number; value?: number | null } }
export interface QcDay { day: string; overall: number | null; status: 'ok' | 'warn' | 'fail' | 'na'; dimensions: QcDimensionResult[]; computed_at: string }

export interface PivotAxisValue { id: string; label: string; total: number }
export interface PivotCount { row: string; col: string; count: number }
export interface KnowledgePivot {
  row: string; col: string; dimensions: string[];
  rows: PivotAxisValue[]; cols: PivotAxisValue[]; cells: PivotCount[];
  pairCount: number; countedPairs: number; grandTotal: number;
}
export type PivotSource = 'document' | 'discussion' | 'meeting_question';

export class KnowledgeRequestError extends Error {
  constructor(public status: number, public details: unknown, message: string) { super(message); }
}
export async function knowledgeRequest<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET', signal?: AbortSignal, body?: unknown): Promise<T> {
  const base = BASE_URL.replace(/\/$/, '');
  const res = await fetch(`${base}${path}`, { method, credentials: 'include', headers: body === undefined ? headers() : { ...headers(), 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body) });
  if (!res.ok) {
    let msg = res.statusText;
    let details;
    try { details = await res.json(); msg = details?.message || msg; } catch { /* ignore */ }
    throw new KnowledgeRequestError(res.status, details, `${res.status}: ${msg}`);
  }
  return res.json() as Promise<T>;
}

export const knowledgeApi = {
  getPivot(workspaceId: string, row: string, col: string, source: PivotSource | '', signal?: AbortSignal) {
    const q = new URLSearchParams({ workspaceId, row, col });
    if (source) q.set('source', source);
    return knowledgeRequest<{ data: KnowledgePivot; meta: ViewMeta }>(`/knowledge/pivot?${q}`, 'GET', signal);
  },
  getCapabilityMatrix(workspaceId?: string, signal?: AbortSignal) {
    const query = workspaceId ? '?' + new URLSearchParams({ workspaceId }) : '';
    return knowledgeRequest<CapabilityMatrix>(
      '/content-library/matrix/capability-project' + query,
      'GET',
      signal,
    );
  },
  getQcDaily(days = 14, workspaceId?: string, signal?: AbortSignal) {
    const q = new URLSearchParams({ days: String(days) });
    if (workspaceId) q.set('workspaceId', workspaceId);
    return knowledgeRequest<{ dimensions: QcDimensionDef[]; days: QcDay[] }>(
      '/content-library/qc/daily?' + q,
      'GET',
      signal,
    );
  },
  runQc(workspaceId?: string) {
    return knowledgeRequest<QcDay>(
      '/content-library/qc/run' + (workspaceId ? '?' + new URLSearchParams({ workspaceId }) : ''),
      'POST',
    );
  },
  getCell(capabilityId: string, projectKey: string, workspaceId?: string, signal?: AbortSignal) {
    const q = new URLSearchParams({ capabilityId, projectKey });
    if (workspaceId) q.set('workspaceId', workspaceId);
    return knowledgeRequest<MatrixCell & { documents: CellDocument[] }>(
      `/content-library/matrix/cell?${q}`,
      'GET',
      signal,
    );
  },
};
