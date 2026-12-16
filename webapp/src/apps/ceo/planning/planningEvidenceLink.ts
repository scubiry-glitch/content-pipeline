import type { CeoGoalBoardItem } from './planningApi';

export function planningEvidenceLink(key: string, scopeId: string | null, ref?: CeoGoalBoardItem['reference']) {
  const params = new URLSearchParams({ line: ref?.lineId ?? key });
  if (scopeId) params.set('scopeId', scopeId);
  if (ref) {
    params.set('view', 'execution');
    params.set('version', ref.version);
    // 链接只定位一条，避免长故事线令 URL 超长，其他来源由服务端按当前权限重读。
    if (ref.ledgerIds.length) params.set('ledger', ref.ledgerIds[0]);
  }
  return '/kb/storylines?' + params;
}
