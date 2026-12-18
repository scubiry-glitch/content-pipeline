import { ReviewError } from './decision.js';
import { snapshots, sourceTitles } from './reviewRead.js';
import { kinds, reviewOf } from './review.js';
import { refreshScopeSuggestions, type SuggestDb } from './suggestRepository.js';
import { knowledgeLines } from './suggestTriggers.js';

// 单场按需计算，不创建待审行。已有建议的类别走同一份审核队列。
export async function recommendations(db: SuggestDb, ws: string, id: string) {
  const [row] = await snapshots(db, ws, id);
  if (!row) throw new ReviewError(404, 'NOT_FOUND');
  const review = reviewOf(row);
  const empty = { reviewVersion: review.reviewVersion, items: [] };
  const policy =
    (await db.query("SELECT settings->'storylineAutomation' AS policy FROM workspaces WHERE id=$1", [ws])).rows[0]
      ?.policy ?? {};
  if (
    policy.paused === true ||
    policy.suggestions === false ||
    (Object.hasOwn(policy, 'pilotScopeId') &&
      !row.bindings.some((b) => b.kind === 'project' && b.scopeId === String(policy.pilotScopeId).toLowerCase()))
  )
    return { ...empty, state: 'paused' };
  const missing = kinds.filter(
    (k) =>
      !review.deferredKinds.includes(k) && ![...row.bindings, ...review.suggestions].some((b) => b.kind === k),
  );
  if (!missing.length) return { ...empty, state: 'empty' };
  const { rows } = await refreshScopeSuggestions(db, ws, {
    apply: false,
    source: 'manual',
    meetingIds: [id],
    loadLines: knowledgeLines,
  });
  const items = rows
    .filter((r) => missing.includes(r.kind))
    .map((r) => ({
      kind: r.kind,
      scopeId: r.scopeId,
      name: r.name,
      score: r.score,
      rank: r.rank,
      reasons: r.reasons.map(
        (t) => ({ mention: '标题或正文提及', people: '共同参会人', storyline: '同一故事线' })[t.signal],
      ),
      sources: [...new Set(r.reasons.flatMap((t) => (t.signal === 'mention' ? [id] : (t.sources ?? []))))],
    }));
  const titles = await sourceTitles(db, ws, id, items.flatMap(item => item.sources));
  return { sourceTitles: titles, reviewVersion: review.reviewVersion, state: items.length ? 'ok' : 'empty', items };
}
