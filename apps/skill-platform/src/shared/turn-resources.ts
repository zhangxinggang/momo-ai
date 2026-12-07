export interface ResourceFileEdit {
  path: string;
  content: string | null;
}

export interface TurnResourceDraft {
  id: string;
  kind: 'skill' | 'tool';
  name: string;
  reason: string;
  sourceId?: string;
  scope?: string;
  status: 'pending' | 'saved' | 'replaced' | 'discarded' | 'restored';
  target?: string;
  savedName?: string;
}

export type DraftAction = 'save' | 'replace' | 'discard' | 'restore';
export interface DraftFileReview {
  path: string;
  before: string | null;
  after: string | null;
}
