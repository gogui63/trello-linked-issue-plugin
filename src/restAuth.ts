import { TRELLO_API_KEY } from './config';
import type { TrelloRestApi } from './types';

/** Least privilege: read-only token, renewed every 30 days. */
export const AUTHORIZE_OPTIONS = { scope: 'read', expiration: '30days' } as const;

/** Where the backend client gets the caller's Trello token from. */
export type TokenSource = {
  getToken: () => Promise<string | null>;
  clearToken: () => Promise<void>;
};

type HasRestApi = { getRestApi: () => TrelloRestApi };

export function isRestApiConfigured(): boolean {
  return Boolean(TRELLO_API_KEY);
}

export function tokenSource(t: HasRestApi): TokenSource {
  return {
    getToken: async () => (isRestApiConfigured() ? t.getRestApi().getToken() : null),
    clearToken: async () => {
      if (isRestApiConfigured()) await t.getRestApi().clearToken();
    },
  };
}

export async function isAuthorized(t: HasRestApi): Promise<boolean> {
  if (!isRestApiConfigured()) return false;
  return t.getRestApi().isAuthorized();
}

/** Opens Trello's consent window. Must run from a user click. */
export async function authorize(t: HasRestApi): Promise<void> {
  await t.getRestApi().authorize(AUTHORIZE_OPTIONS);
}
