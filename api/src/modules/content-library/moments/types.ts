import type { StorylineQueryClient } from '../storylines/repository.js';

export type MomentDb = StorylineQueryClient;
export type MomentKind = 'glimmer' | 'letter' | 'echo' | 'highlight';
export type MomentSource = {
  sourceType: 'meeting' | 'document';
  sourceId: string;
  sourceTitle: string;
  sourceAt: string | null;
  /** Only the source reader supplies this. Never expose the fingerprint in the API. */
  sourceRevision?: string;
  passages: Array<{ text: string; turn: number | null }>;
};

export type MomentDraft = {
  kind: MomentKind;
  title: string;
  quote: string;
  body: string;
  turn: number | null;
};

export type Moment = Omit<MomentSource, 'sourceRevision' | 'passages'> & MomentDraft & {
  id: string;
  createdAt: string;
  hasImage: boolean;
};
