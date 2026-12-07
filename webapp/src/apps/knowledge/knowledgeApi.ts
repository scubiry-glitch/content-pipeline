// webapp/src/apps/knowledge/knowledgeApi.ts
// App 2 知识应用客户端（ADR-006 P4.5）：能力 × 项目矩阵。

import { API_KEY, BASE_URL } from '../../api/client';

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

async function get<T>(path: string): Promise<T> {
  const base = BASE_URL.replace(/\/$/, '');
  const res = await fetch(`${base}/content-library${path}`, { credentials: 'include', headers: headers() });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json())?.message || msg; } catch { /* ignore */ }
    throw new Error(`${res.status}: ${msg}`);
  }
  return res.json() as Promise<T>;
}

export const knowledgeApi = {
  getCapabilityMatrix() {
    return get<CapabilityMatrix>('/matrix/capability-project');
  },
  getCell(capabilityId: string, projectKey: string) {
    const q = new URLSearchParams({ capabilityId, projectKey });
    return get<MatrixCell & { documents: CellDocument[] }>(`/matrix/cell?${q}`);
  },
};
