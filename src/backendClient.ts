import { BACKEND_BASE_URL, TRELLO_API_KEY } from './config';
import type { TokenSource } from './restAuth';
import type { LinkedCard, ResolvedLinkedCard, TrelloCardSummary } from './types';

function requireBackendUrl(): string {
  if (!BACKEND_BASE_URL) {
    throw new Error('missing-backend-url');
  }
  return BACKEND_BASE_URL.replace(/\/$/, '');
}

/** Calls the backend on behalf of the current member, with their own Trello token. */
export function createBackendClient(tokens: TokenSource) {
  async function backendFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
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

    if (!response.ok) {
      const code = (response.status === 401 || response.status === 403)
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
      if (response.status === 404) throw new Error('not-found');
      throw new Error('network');
    }

    return response.json() as Promise<T>;
  }

  return {
    findCardByShortLink(shortLink: string): Promise<TrelloCardSummary> {
      return backendFetch<TrelloCardSummary>(`/api/cards/${encodeURIComponent(shortLink)}`);
    },

    searchCards(query: string): Promise<TrelloCardSummary[]> {
      return backendFetch<TrelloCardSummary[]>(`/api/cards/search?q=${encodeURIComponent(query)}`);
    },

    async resolveLinkedCards(links: LinkedCard[]): Promise<ResolvedLinkedCard[]> {
      if (links.length === 0) return [];
      return backendFetch<ResolvedLinkedCard[]>('/api/cards/resolve-linked', {
        method: 'POST',
        body: JSON.stringify({ links }),
      });
    },

    /** false when the write failed; throws 'unauthorized' so that the member can authorize again. */
    async writeReciprocalLink(targetCardId: string, link: LinkedCard): Promise<boolean> {
      try {
        await backendFetch<{ ok: true }>('/api/links/reciprocal', {
          method: 'POST',
          body: JSON.stringify({ targetCardId, link }),
        });
        return true;
      } catch (error) {
        if (error instanceof Error && error.message === 'unauthorized') throw error;
        return false;
      }
    },

    async removeReciprocalLink(targetCardId: string, sourceCardId: string): Promise<void> {
      await backendFetch<{ ok: true }>('/api/links/reciprocal', {
        method: 'DELETE',
        body: JSON.stringify({ targetCardId, sourceCardId }),
      });
    },

    /**
     * null when the backend could not be reached or refused the card.
     * Throws 'unauthorized' so that the caller can ask the member to authorize again.
     */
    async fetchReciprocalLinks(cardId: string): Promise<LinkedCard[] | null> {
      try {
        const res = await backendFetch<{ links: LinkedCard[] }>(`/api/links/card/${encodeURIComponent(cardId)}`);
        return res.links ?? [];
      } catch (error) {
        if (error instanceof Error && error.message === 'unauthorized') throw error;
        return null;
      }
    },
  };
}

export type BackendClient = ReturnType<typeof createBackendClient>;
