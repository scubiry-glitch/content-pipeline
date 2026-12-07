// Relation review API — ADR-005 G2.4 复核工作台
// GET  /api/v1/meeting-notes/relations/review?status=&rel=&meetingId=&limit=
// POST /api/v1/meeting-notes/relations/:id/confirm
// POST /api/v1/meeting-notes/relations/:id/reject { reason? }

import { MEETING_NOTES_API_BASE } from './meetingNotes';

export interface ReviewNode { type: string; id: string; text: string | null; meetingId: string | null }

export interface ReviewRelation {
  id: string;
  workspaceId: string;
  rel: string;
  layer: string;
  status: string;
  createdBy: string;
  confidence: number | null;
  meetingId: string | null;
  meetingTitle: string | null;
  meetingDate: string | null;
  promptVersion: string | null;
  evidence: unknown;
  attrs: Record<string, unknown>;
  createdAt: string | null;
  src: ReviewNode;
  dst: ReviewNode;
}

export interface EvidenceQuote { turn: string | number | null; quote: string }

/** 关系类型 → 中文标签 */
export const REL_LABEL: Record<string, string> = {
  supersedes: '推翻',
  completes: '完成',
  falsifies: '证伪',
  confirms: '证实',
  cancels: '取消',
  resolves: '解决',
  progresses: '推进',
  based_on: '基于',
  re_raises: '再次提出',
  reuses: '复用',
  same_as: '相同',
  reaffirms: '重申',
  validates: '验证',
  invalidates: '否定',
};

/** L2 跨会议关系（staged Stage 2 产出、可能进入复核的类型），按风险从高到低 */
export const L2_RELS = ['supersedes', 'completes', 'cancels', 'confirms', 'falsifies', 'resolves', 'validates', 'invalidates', 'same_as', 'progresses', 'based_on', 'reaffirms', 're_raises', 'reuses'];

export const relLabel = (rel: string) => REL_LABEL[rel] ?? rel;

/** 节点类型 → 中文 */
export const NODE_TYPE_LABEL: Record<string, string> = {
  'mn.decision': '决策',
  'mn.commitment': '承诺',
  'mn.assumption': '假设',
  'mn.question': '问题',
  'mn.risk': '风险',
  'mn.judgment': '判断',
  'mn.counterfactual': '反事实',
  'mn.meeting': '会议',
  'content.entity': '实体',
};

/** evidence 形态不固定：数组 / 单对象 / 字符串，统一抽成 { turn, quote } */
export function normalizeEvidence(ev: unknown): EvidenceQuote[] {
  const arr = Array.isArray(ev) ? ev : ev == null ? [] : [ev];
  const out: EvidenceQuote[] = [];
  for (const e of arr) {
    if (typeof e === 'string') { if (e.trim()) out.push({ turn: null, quote: e }); continue; }
    if (e && typeof e === 'object') {
      const o = e as Record<string, unknown>;
      const quote = o.quote ?? o.text ?? o.excerpt ?? o.snippet;
      const turn = o.turn ?? o.turnId ?? o.turn_id ?? o.turnIndex ?? o.idx ?? null;
      if (typeof quote === 'string' && quote.trim()) {
        out.push({ turn: typeof turn === 'string' || typeof turn === 'number' ? turn : null, quote });
      }
    }
  }
  return out;
}

const authHeader = () => ({ 'X-API-Key': (import.meta as any).env?.VITE_API_KEY || 'dev-api-key' });

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const hasBody = body !== undefined && body !== null;
  const r = await fetch(`${MEETING_NOTES_API_BASE}${path}`, {
    method,
    headers: hasBody ? { ...authHeader(), 'Content-Type': 'application/json' } : authHeader(),
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let msg = r.statusText;
    try { const j = await r.json(); msg = j?.message ?? j?.code ?? j?.error ?? msg; } catch { /* not json */ }
    const err = new Error(`${method} ${path} → ${r.status}: ${msg}`);
    (err as any).status = r.status;
    throw err;
  }
  return r.json();
}

export const relationReviewApi = {
  list(opts: { status?: 'proposed' | 'active' | 'rejected' | 'all'; rel?: string; meetingId?: string; limit?: number } = {}) {
    const q = new URLSearchParams();
    if (opts.status) q.set('status', opts.status);
    if (opts.rel) q.set('rel', opts.rel);
    if (opts.meetingId) q.set('meetingId', opts.meetingId);
    if (opts.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return call<{ items: ReviewRelation[] }>('GET', `/relations/review${qs ? `?${qs}` : ''}`);
  },
  confirm(id: string) {
    return call<{ ok: boolean }>('POST', `/relations/${encodeURIComponent(id)}/confirm`);
  },
  reject(id: string, reason?: string | null) {
    return call<{ ok: boolean }>('POST', `/relations/${encodeURIComponent(id)}/reject`, reason ? { reason } : {});
  },
};
