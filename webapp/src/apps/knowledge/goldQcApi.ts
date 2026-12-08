import { knowledgeRequest, type QcDimensionResult } from './knowledgeApi';
export type StandardKind = 'storyline' | 'document' | 'synthesis';
export type Tier = 'high' | 'mid' | 'low';
export interface GoldItem {
  id: string;
  kind: StandardKind;
  target_id: string;
  title: string;
  expected_score: number | null;
  expected_tier: Tier | null;
  rubric_notes: string | null;
  tags: string[];
}
export interface GoldReport {
  editable: boolean;
  goldStandards: GoldItem[];
  rubric: { id: string; step: string; name: string; positive: string; negative: string }[];
  history: {
    trend: 'improving' | 'stable' | 'regressing' | 'na';
    deltaOverall: number | null;
    windowDays: number;
    series: { day: string; overall: number | null; delta: number | null }[];
  };
  evaluation: {
    total: number;
    evaluated: number;
    matched: number;
    driftCount: number;
    items: { id: string; actualScore: number | null; actualTier: Tier | null; passed: boolean | null }[];
  };
  calibration: { day: string; dimensions: QcDimensionResult[] }[];
}
const base = '/content-library/qc';
export const goldQcApi = {
  read(ws: string, signal: AbortSignal) {
    return knowledgeRequest<GoldReport>(
      base + '/history?' + new URLSearchParams({ workspaceId: ws, days: '30' }),
      'GET',
      signal,
    );
  },
  save(
    ws: string,
    body: {
      kind: StandardKind;
      targetId: string;
      title: string;
      expectedScore: number | null;
      expectedTier: Tier | null;
      rubricNotes: string;
      tags: string[];
    },
  ) {
    return knowledgeRequest<GoldItem>(
      base + '/gold-standards?' + new URLSearchParams({ workspaceId: ws }),
      'POST',
      undefined,
      body,
    );
  },
  remove(ws: string, id: string) {
    return knowledgeRequest(
      base + '/gold-standards/' + encodeURIComponent(id) + '?' + new URLSearchParams({ workspaceId: ws }),
      'DELETE',
    );
  },
};
