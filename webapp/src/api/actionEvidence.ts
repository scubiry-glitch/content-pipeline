import { knowledgeRequest, type KnowledgeViewResponse } from '../apps/knowledge/knowledgeApi';
type Citation = { turn: number; quote: string };
type Reading = {
  state: 'assigned' | 'accepted' | 'pending' | 'none';
  source: Citation;
  response?: Citation | null;
};
export type EvidencePreview = {
  meetingId: string;
  sourceVersion: string;
  issue: 'unlocated' | 'ambiguous' | 'conflict' | 'incomplete' | 'limit' | null;
  relocated: boolean;
  focus: Citation | null;
  lines: { turn: number; speaker: string | null; text: string; kind: 'source' | 'reply' }[];
};
export type EvidenceReview = {
  state: Reading['state'];
  basis: Reading | null;
  context: Reading | null;
  reason: 'invalid' | 'conflict' | null;
};
export function evidencePath(id: string, scopeId?: string | null) {
  return (
    '/meeting-notes/commitments/' +
    encodeURIComponent(id) +
    '/evidence' +
    (scopeId ? '?scopeId=' + encodeURIComponent(scopeId) : '')
  );
}

export const actionEvidenceApi = {
  preview: (id: string, scopeId?: string | null) =>
    knowledgeRequest<KnowledgeViewResponse<EvidencePreview>>(evidencePath(id, scopeId)),
  review: (id: string, sourceVersion: string, scopeId?: string | null) =>
    knowledgeRequest<KnowledgeViewResponse<EvidenceReview>>(evidencePath(id, scopeId), 'POST', undefined, {
      sourceVersion,
      confirmed: true,
    }),
};
