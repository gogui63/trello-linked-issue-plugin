export type RelationKey =
  | 'blocks'
  | 'isBlockedBy'
  | 'parentOf'
  | 'childOf'
  | 'duplicates'
  | 'duplicatedBy'
  | 'clones'
  | 'clonedBy'
  | 'relatesTo';

export type LinkedCard = {
  id: string;
  shortLink: string;
  url: string;
  relation: RelationKey;
  createdAt: string;
  createdBy?: string;
  /** Written by plugin versions before the v1 API; ignored now. */
  reciprocal?: boolean;
};

export type TrelloCardSummary = {
  id: string;
  name: string;
  shortLink?: string;
  shortUrl?: string;
  url?: string;
  idBoard?: string;
  idList?: string;
  labels?: Array<{ id: string; name?: string; color?: string }>;
  due?: string | null;
  dueComplete?: boolean;
  closed?: boolean;
  dateLastActivity?: string;
};

export type ResolvedLinkedCard = {
  link: LinkedCard;
  card?: TrelloCardSummary;
  boardName?: string;
  listName?: string;
  /** pending: link of an older plugin version, not imported by the backend yet. */
  error?: 'unauthorized' | 'not-found' | 'forbidden' | 'network' | 'unknown' | 'pending';
};

/**
 * A card whose link with the card asked for was deleted, when, and the dates of the older plugins'
 * copies of that link already seen by the backend (never imported again).
 */
export type Deletion = { id: string; deletedAt: string; copies?: string[] };

export type CardLinks = { links: ResolvedLinkedCard[]; deletions: Deletion[] };

export type BadgeSummary = {
  total: number;
  blockers: number;
  blocking: number;
};

export type TrelloRestApi = {
  isAuthorized: () => Promise<boolean>;
  getToken: () => Promise<string | null>;
  authorize: (options: { scope: string; expiration: string }) => Promise<string>;
  clearToken: () => Promise<void>;
};

export type TrelloPowerUpApi = {
  initialize: (capabilities: Record<string, unknown>, options?: Record<string, unknown>) => void;
  iframe: (options?: Record<string, unknown>) => TrelloIframe;
  restApiError?: Record<string, unknown>;
};

export type TrelloIframe = {
  get: (scope: string, visibility: string, key?: string, defaultValue?: unknown) => Promise<unknown>;
  set: (scope: string, visibility: string, keyOrObject: string | Record<string, unknown>, value?: unknown) => Promise<void>;
  remove: (scope: string, visibility: string, key: string | string[]) => Promise<void>;
  card: (...fields: string[]) => Promise<Record<string, unknown>>;
  board: (...fields: string[]) => Promise<Record<string, unknown>>;
  member: (...fields: string[]) => Promise<Record<string, unknown>>;
  getContext: () => {
    card?: string;
    board?: string;
    member?: string;
    permissions?: { board?: 'read' | 'write'; card?: 'read' | 'write' };
  };
  popup: (options: Record<string, unknown>) => Promise<void>;
  closePopup: () => Promise<void>;
  sizeTo: (selector: string) => Promise<void>;
  render: (callback: () => Promise<void> | void) => void;
  signUrl: (url: string) => string;
  getRestApi: () => TrelloRestApi;
};

declare global {
  interface Window {
    TrelloPowerUp: TrelloPowerUpApi;
  }
}
