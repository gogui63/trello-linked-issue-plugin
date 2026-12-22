import { PLUGIN_DATA_KEY } from './config';
import { isRelationKey, normalizeLinks } from './linkedCards';
import type { CardLinks, Deletion, LinkedCard, TrelloIframe } from './types';

/**
 * Links that plugin versions before the v1 API stored in the card's pluginData. This version only
 * reads them: the backend imports them, and nothing here rewrites them.
 */
export async function getLinks(t: TrelloIframe): Promise<LinkedCard[]> {
  return normalizeLinks(await t.get('card', 'shared', PLUGIN_DATA_KEY, []));
}

/** Changed after each write, so that Trello asks for the card's badges again. */
const REVISION_KEY = 'linkedCardsRevision';

/** Bumps the revision of the current card, or of another card given by id (Trello accepts a card id as scope). */
export async function touchLinks(t: TrelloIframe, card: string = 'card'): Promise<void> {
  await t.set(card, 'shared', REVISION_KEY, Date.now());
}

/** Signature of the card's plugin data: when it changes, cached badge counts are stale. */
export async function linksSignature(t: TrelloIframe): Promise<string> {
  const [revision, links] = await Promise.all([t.get('card', 'shared', REVISION_KEY, 0), t.get('card', 'shared', PLUGIN_DATA_KEY, [])]);
  return JSON.stringify([revision, links]);
}

export async function getCurrentCardIdentity(t: TrelloIframe): Promise<{ id: string; shortLink: string; url: string }> {
  const card = await t.card('id', 'shortLink', 'url');
  return {
    id: String(card.id),
    shortLink: String(card.shortLink),
    url: String(card.url),
  };
}

export async function getCurrentContext(t: TrelloIframe): Promise<{
  memberId?: string;
  boardId?: string;
  cardId?: string;
}> {
  const context = t.getContext();
  return {
    memberId: context.member,
    boardId: context.board,
    cardId: context.card,
  };
}

/** Whether the backend deleted this link after the entry was created, as its import judges it. */
function deletedSince(link: LinkedCard, deletions: Map<string, Deletion>): boolean {
  const deletion = deletions.get(link.id.toLowerCase());
  if (!deletion) return false;
  const created = Date.parse(link.createdAt);
  // No usable date, or one ahead of the clock: the backend ignores it, the deletion wins.
  if (Number.isNaN(created) || created > Date.now()) return true;
  // This very copy was already imported or deleted: never a new link again.
  if (deletion.copies?.includes(new Date(created).toISOString())) return true;
  return Date.parse(deletion.deletedAt) >= created;
}

/**
 * Direct links of older plugin versions that the backend does not list yet and has not deleted
 * since: they wait for their import. The badges count them, so the section and the popup list
 * them (and let a member remove them). Received entries (`reciprocal: true`) are left out: the
 * other card holds them.
 */
export function pendingLegacyLinks(legacy: LinkedCard[], { links, deletions }: CardLinks, cardId?: string): LinkedCard[] {
  const listed = new Set(links.map(({ link }) => link.id.toLowerCase()));
  const deleted = new Map(deletions.map((d) => [d.id.toLowerCase(), d]));
  const seen = new Set<string>();
  return legacy.filter((link) => {
    // The backend's import only takes well-formed entries (sanitizeLink): the others never wait.
    if (!/^[a-f0-9]{24}$/i.test(link.id) || !/^[A-Za-z0-9]{8}$/.test(link.shortLink) || !isRelationKey(link.relation)) return false;
    const id = link.id.toLowerCase();
    if (id === cardId?.toLowerCase()) return false;
    if (link.reciprocal === true || listed.has(id) || seen.has(id) || deletedSince(link, deleted)) return false;
    seen.add(id);
    return true;
  });
}

/** pendingLegacyLinks for the current card; none when its pluginData cannot be read. */
export async function readPendingLinks(t: TrelloIframe, cardLinks: CardLinks): Promise<LinkedCard[]> {
  return pendingLegacyLinks(await getLinks(t).catch(() => []), cardLinks, t.getContext().card);
}
