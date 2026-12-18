export type SubjectKind = 'person' | 'project' | 'organization';
type Choice = { id: string; name: string };
export type LedgerItem = {
  kind: 'commitment' | 'decision';
  id: string;
  text: string;
  anchors: number[] | null;
  state: string;
  dueAt: string | null;
  owner: string | null;
};
export type Clarification = { itemKind: LedgerItem['kind']; itemId: string; version: number } & (
  | { action: 'withdraw' }
  | {
      action: 'save';
      boundary: string;
      note: string;
      validFrom?: string;
      validUntil?: string;
      handoverAt?: string;
      commissionerId?: string;
      executorId?: string;
    }
);
export type FollowData = {
  items: LedgerItem[];
  reports?: {anchors?:number[];kind:string;id:string;meetingId:string;text:string;rel:string;status:string;turn:number|null;personId:string|null;state:string}[];
  people: Choice[];
  projects: Choice[];
  organizations: Choice[];
  writable: boolean;
  decisions: {
    id: string;
    name: string | null;
    effective: boolean;
    createdAt: string;
    kind: 'project' | 'client';
  }[];
  notes: { id: string; decisionId: string; version: number; request: Clarification; createdAt: string }[];
  references: { ledger: string; lineId: string; label: string; version: string }[] | null;
};
type Rank = { name: string; score: number; rank: number };
export type Impact = {
  state: 'computed' | 'empty' | 'not_computed';
  reason?: string;
  computedAt: string | null;
  items: {
    meetingId: string;
    title: string;
    current: Rank[];
    without: Rank[];
    skipped: 'bound' | 'locked' | 'deferred' | null;
    conflicts: string[];
  }[];
};
export type History = Choice & {
  aliases: string[];
  events: {
    meetingId: string;
    title: string;
    observedAt: string;
    project: string | null;
    projectFrom: string | null;
    projectState: string | null;
    state: string;
    roles: { label: string }[];
    related?:{id:string;kind:string;text:string}[];
    notes: {
      id: string;
      anchors: number[];
      boundary: string;
      version: number;
      commissioner: string | null;
      executor: string | null;
      handoverAt: string | null;
      from: string | null;
      until: string | null;
    }[];
  }[];
};
