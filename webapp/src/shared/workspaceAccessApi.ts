// webapp/src/shared/workspaceAccessApi.ts
// 跨工作区访问诊断客户端：仅向 /api/v1/workspace-access/locate 询问当前用户其他工作区是否拥有该资源权限。

const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const BASE_URL = (env.VITE_API_BASE || '/api/v1').replace(/\/$/, '');
const API_KEY = env.VITE_API_KEY || '';

export type ResourceAccessKind =
  | 'meeting'
  | 'person'
  | 'scope'
  | 'knowledge_node'
  | 'storyline'
  | 'sandbox'
  | 'expert'
  | 'task'
  | 'asset'
  | 'hot_topic';

export interface WorkspaceAccessSummary {
  id: string;
  name: string;
  slug: string;
  role: 'owner' | 'admin' | 'member';
}

export interface WorkspaceAccessLocateResult {
  status: 'switch_workspace' | 'in_current_workspace' | 'no_access' | 'no_workspace';
  currentWorkspace: WorkspaceAccessSummary | null;
  targetWorkspace: WorkspaceAccessSummary | null;
  candidateWorkspaces: WorkspaceAccessSummary[];
  hasAnyWorkspace: boolean;
}

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    } else if (API_KEY) {
      headers['X-API-Key'] = API_KEY;
    }
  } catch {
    if (API_KEY) headers['X-API-Key'] = API_KEY;
  }
  return headers;
}

export function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const direct = (err as { status?: unknown }).status;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const nested = (err as { response?: { status?: unknown } }).response?.status;
  if (typeof nested === 'number' && Number.isFinite(nested)) return nested;
  const msg = (err as { message?: unknown }).message;
  if (typeof msg === 'string') {
    const m = msg.match(/(?:→|HTTP)\s*(\d{3})\b/);
    if (m) return Number(m[1]);
  }
  return null;
}

export async function locateResourceWorkspace(
  kind: ResourceAccessKind,
  id: string,
  opts?: { sourceKind?: string; signal?: AbortSignal },
): Promise<WorkspaceAccessLocateResult> {
  const params = new URLSearchParams({ kind, id });
  if (opts?.sourceKind) params.set('sourceKind', opts.sourceKind);
  const base = BASE_URL.replace(/\/$/, '');
  const res = await fetch(`${base}/workspace-access/locate?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
    headers: buildHeaders(),
    signal: opts?.signal,
  });
  if (!res.ok) {
    const err = new Error(`GET /workspace-access/locate → ${res.status}`);
    (err as { status?: number }).status = res.status;
    throw err;
  }
  return (await res.json()) as WorkspaceAccessLocateResult;
}
