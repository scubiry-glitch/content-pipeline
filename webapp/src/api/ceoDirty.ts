// CEO L4 dirty（ADR-005 G4.3）— relation.changed 后需要重新生成的 CEO 生成项
// GET  /api/v1/ceo/l4/dirty?scopeId=<uuid> → { items: CeoDirtyItem[] }
// 刷新复用既有 POST /api/v1/ceo/runs/enqueue { axis, scopeKind?, scopeId? }

export interface CeoDirtyItem {
  scopeId: string | null;
  axis: string;
  room: string;
  dirtyAt: string;
  reason: string | null;
  markCount: number;
}

export async function fetchCeoDirty(scopeId?: string | null): Promise<CeoDirtyItem[]> {
  const qs = scopeId ? `?scopeId=${encodeURIComponent(scopeId)}` : '';
  const r = await fetch(`/api/v1/ceo/l4/dirty${qs}`);
  if (!r.ok) throw new Error(`GET /ceo/l4/dirty → ${r.status}`);
  const j = (await r.json()) as { items?: CeoDirtyItem[] };
  return Array.isArray(j?.items) ? j.items : [];
}

export async function enqueueCeoRefresh(item: Pick<CeoDirtyItem, 'axis' | 'scopeId'>): Promise<string> {
  const r = await fetch('/api/v1/ceo/runs/enqueue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      axis: item.axis,
      ...(item.scopeId ? { scopeKind: 'project', scopeId: item.scopeId } : {}),
      metadata: { source: 'l4-dirty-refresh' },
    }),
  });
  const data = (await r.json().catch(() => ({}))) as { ok?: boolean; runId?: string; error?: string };
  if (!r.ok || !data.ok || !data.runId) throw new Error(data.error ?? `入队失败 (${r.status})`);
  return data.runId;
}
