import { BACKEND_BASE_URL, TRELLO_API_KEY } from './config';
import type { TokenSource } from './restAuth';
import type { BadgeSummary, CardLinks, Deletion, RelationKey, ResolvedLinkedCard, TrelloCardSummary } from './types';

function requireBackendUrl(): string {
  if (!BACKEND_BASE_URL) {
    throw new Error('missing-backend-url');
  }
  return BACKEND_BASE_URL.replace(/\/$/, '');
}

/** Calls the backend on behalf of the current member, with their own Trello token. */
export function createBackendClient(tokens: TokenSource) {
  async function backendFetch<T>(path: string, options?: RequestInit): Promise<T>;
  async function backendFetch<T>(path: string, options: RequestInit, allowed: number[]): Promise<{ status: number; body: T }>;
  async function backendFetch<T>(path: string, options: RequestInit = {}, allowed?: number[]): Promise<unknown> {
    const baseUrl = requireBackendUrl();
    const token = await tokens.getToken();
    if (!token) throw new Error('unauthorized');

    const response = await fetch(`${baseUrl}${path}`, {
      ...options,
      credentials: 'omit',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        // The token was issued for the plugin's key: tell the backend which key to verify it with.
        ...(TRELLO_API_KEY ? { 'x-trello-key': TRELLO_API_KEY } : {}),
        ...(options.headers || {}),
      },
    });

    if (allowed?.includes(response.status)) {
      return { status: response.status, body: (await response.json()) as T };
    }
    if (!response.ok) {
      const code = (response.status === 400 || response.status === 401 || response.status === 403)
        ? ((await response.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code
        : undefined;
      if (response.status === 401) {
        if (code === 'invalid-token') {
          // Expired or revoked token: forget it so that the member is asked to authorize again.
          await tokens.clearToken().catch(() => undefined);
          throw new Error('unauthorized');
        }
        // Missing token or bad API key on the backend's side: authorizing again would not help.
        throw new Error('misconfigured');
      }
      if (response.status === 403) {
        throw new Error(code === 'forbidden-workspace' ? 'forbidden-workspace' : 'forbidden');
      }
      if (response.status === 400) throw new Error(code ?? 'invalid-body');
      if (response.status === 404) throw new Error('not-found');
      throw new Error('network');
    }

    const body = response.status === 204 ? undefined : ((await response.json()) as T);
    return allowed ? { status: response.status, body } : body;
  }

  return {
    async searchCards(query: string): Promise<TrelloCardSummary[]> {
      const res = await backendFetch<{ cards: TrelloCardSummary[] }>(`/api/v1/cards/search?q=${encodeURIComponent(query)}`);
      return res.cards ?? [];
    },

    /**
     * Links of the card from the backend (source of truth), with the state of each linked card, and
     * the cards whose link with this one was deleted (to drop stale copies).
     */
    async getLinks(cardId: string, resolve = true, relation?: RelationKey): Promise<CardLinks> {
      const query = new URLSearchParams();
      if (resolve) query.set('resolve', 'true');
      if (relation) query.set('relation', relation);
      const qs = query.toString();
      const res = await backendFetch<{ links: ApiLink[]; deletions?: Deletion[] }>(
        `/api/v1/cards/${encodeURIComponent(cardId)}/links${qs ? `?${qs}` : ''}`,
      );
      return { links: (res.links ?? []).map(toResolved), deletions: res.deletions ?? [] };
    },

    /**
     * Creates the link. 'conflict' when another relation links the two cards (send replace to
     * change it): the existing relation comes back in `link`.
     */
    async putLink(
      cardId: string,
      targetRef: string,
      relation: RelationKey,
      replace = false,
    ): Promise<{ outcome: 'created' | 'unchanged' | 'replaced' | 'conflict'; link: ResolvedLinkedCard }> {
      const res = await backendFetch<{ link: ApiLink; created?: boolean; replaced?: boolean }>(
        `/api/v1/cards/${encodeURIComponent(cardId)}/links/${encodeURIComponent(targetRef)}${replace ? '?replace=true' : ''}`,
        { method: 'PUT', body: JSON.stringify({ relation }) },
        [409],
      );
      const outcome = res.status === 409 ? 'conflict' : res.body.created ? 'created' : res.body.replaced ? 'replaced' : 'unchanged';
      return { outcome, link: toResolved(res.body.link) };
    },

    /** Idempotent: succeeds when the link was already gone. */
    async deleteLink(cardId: string, targetRef: string): Promise<void> {
      await backendFetch<void>(`/api/v1/cards/${encodeURIComponent(cardId)}/links/${encodeURIComponent(targetRef)}`, {
        method: 'DELETE',
      });
    },

    /** Link counts of the open cards of a board, keyed by card id. */
    async boardSummary(boardId: string): Promise<Record<string, BadgeSummary & { children: number }>> {
      const res = await backendFetch<{ cards: Record<string, BadgeSummary & { children: number }> }>(
        `/api/v1/boards/${encodeURIComponent(boardId)}/links/summary`,
      );
      return res.cards ?? {};
    },
  };
}

/** A link as /api/v1 returns it, seen from the card asked for. */
type ApiLink = {
  target: { id: string; shortLink: string | null; url: string | null };
  relation: RelationKey;
  createdAt: string;
  createdBy: { id: string | null; fullName: string | null } | null;
  card?: TrelloCardSummary | null;
  boardName?: string | null;
  listName?: string | null;
  error?: ResolvedLinkedCard['error'] | null;
};

/** Maps an API link to the shape the section and the badges render. */
export function toResolved(link: ApiLink): ResolvedLinkedCard {
  const shortLink = link.target.shortLink ?? '';
  return {
    link: {
      id: link.target.id,
      shortLink,
      url: link.target.url ?? (shortLink ? `https://trello.com/c/${shortLink}` : ''),
      relation: link.relation,
      createdAt: link.createdAt,
      ...(link.createdBy?.fullName ? { createdBy: link.createdBy.fullName } : {}),
    },
    ...(link.card ? { card: link.card } : {}),
    ...(link.boardName ? { boardName: link.boardName } : {}),
    ...(link.listName ? { listName: link.listName } : {}),
    ...(link.error ? { error: link.error } : {}),
  };
}

export type BackendClient = ReturnType<typeof createBackendClient>;
