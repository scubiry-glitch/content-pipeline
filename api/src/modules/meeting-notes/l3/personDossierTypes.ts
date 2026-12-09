// api/src/modules/meeting-notes/l3/personDossierTypes.ts
// 人物单页（Person Dossier）响应类型定义（ADR-006 P2.4）

import type { ViewMeta } from '../../../kernel/contracts/index.js';

export interface PersonDossierOptions {
  scopeId?: string | null;
  meetingId?: string | null;
  days?: number | null;
}

export interface PersonDossierResult {
  identityEvidence: import('../review/profileEvidence.js').ProfileEvidence;
  person: {
    id: string;
    name: string;
    aliases: string[];
    role: string | null;
    org: string | null;
  };
  reliability: {
    commitTotal: number;
    commitDone: number;
    commitSlipped: number;
    commitKeptRate: number | null;
    assumptionHitRate: number | null;
    counterfactualAccuracy: number | null;
    sampleN: number;
    displayState: string;
  };
  topics: Array<{
    topic: string;
    roleCount: number;
    latestStance: string | null;
    meetingCount: number;
  }>;
  stanceEvolution: Array<{
    id: string;
    topic: string;
    points: Array<{ meeting: string; date: string; value: string; confidence?: number; note?: string }>;
  }>;
  roleDistribution: Array<{ role: string; count: number }>;
  commitments: {
    summary: { total: number; done: number; onTrack: number; atRisk: number; slipped: number; cancelled: number };
    items: Array<{
      id: string;
      text: string;
      state: string;
      progress: number | null;
      dueAt: string | null;
      overdueDays: number | null;
      meetingId: string | null;
      meetingTitle: string | null;
      meetingDate: string | null;
      proposedRelationCount: number;
    }>;
  };
  decisions: Array<{
    id: string;
    title: string;
    rationale: string | null;
    isCurrent: boolean;
    needsReview: boolean;
    meetingId: string | null;
    meetingTitle: string | null;
    createdAt: string | null;
  }>;
  judgments: Array<{
    id: string;
    text: string;
    domain: string | null;
    reuseCount: number;
    meetingId: string | null;
  }>;
  questions: Array<{
    id: string;
    text: string;
    status: string;
    timesRaised: number;
    firstMeetingId: string | null;
  }>;
  silences: Array<{
    id: string;
    topic: string;
    anomalyScore: number | null;
    meetingId: string | null;
    meetingTitle: string | null;
  }>;
  meetings: Array<{
    id: string;
    title: string;
    meetingDate: string | null;
    role: string | null;
  }>;
  meta: ViewMeta;
}
