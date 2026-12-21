import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config', () => ({
  BACKEND_BASE_URL: 'https://backend.test/',
  TRELLO_API_KEY: '0123456789abcdef0123456789abcdef',
}));

const { createBackendClient } = await import('../src/backendClient');

function tokens(token: string | null) {
  return { getToken: vi.fn(async () => token), clearToken: vi.fn(async () => undefined) };
}

function respond(status: number, body: unknown = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('backend client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the member token as a Bearer header, without cookies', async () => {
    const fetchMock = respond(200, { id: 'x' });
    await createBackendClient(tokens('tok123')).findCardByShortLink('AAAAaaaa');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://backend.test/api/cards/AAAAaaaa');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer tok123');
    expect((init.headers as Record<string, string>)['x-trello-key']).toBe('0123456789abcdef0123456789abcdef');
    expect(init.credentials).toBe('omit');
    expect(url).not.toContain('tok123');
  });

  it('does not call the backend without a token', async () => {
    const fetchMock = respond(200);
    await expect(createBackendClient(tokens(null)).searchCards('abc')).rejects.toThrow('unauthorized');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forgets the token when the backend rejects it', async () => {
    respond(401, { error: { code: 'invalid-token' } });
    const source = tokens('expired');
    await expect(createBackendClient(source).searchCards('abc')).rejects.toThrow('unauthorized');
    expect(source.clearToken).toHaveBeenCalledOnce();
  });

  it('keeps the token on a 401 that re-authorizing would not fix (bad key, missing header)', async () => {
    for (const code of ['invalid-key', 'unauthorized', undefined]) {
      respond(401, code ? { error: { code } } : {});
      const source = tokens('tok');
      await expect(createBackendClient(source).searchCards('abc')).rejects.toThrow('misconfigured');
      expect(source.clearToken).not.toHaveBeenCalled();
    }
  });

  it('maps 403 to forbidden without clearing the token', async () => {
    respond(403, { error: { code: 'card-forbidden' } });
    const source = tokens('tok');
    await expect(createBackendClient(source).findCardByShortLink('AAAAaaaa')).rejects.toThrow('forbidden');
    expect(source.clearToken).not.toHaveBeenCalled();
  });

  it('tells a member outside the workspace apart from an unreadable card', async () => {
    respond(403, { error: { code: 'forbidden-workspace' } });
    await expect(createBackendClient(tokens('tok')).searchCards('abc')).rejects.toThrow('forbidden-workspace');
  });

  it('surfaces an expired token from writeReciprocalLink, other failures as false', async () => {
    respond(401, { error: { code: 'invalid-token' } });
    await expect(createBackendClient(tokens('tok')).writeReciprocalLink('c1', {} as never)).rejects.toThrow('unauthorized');
    respond(502);
    expect(await createBackendClient(tokens('tok')).writeReciprocalLink('c1', {} as never)).toBe(false);
  });

  it('reports reciprocal links as unavailable (null) when the call fails', async () => {
    respond(502);
    expect(await createBackendClient(tokens('tok')).fetchReciprocalLinks('c1')).toBeNull();
  });

  it('lets an expired token surface from fetchReciprocalLinks', async () => {
    respond(401, { error: { code: 'invalid-token' } });
    await expect(createBackendClient(tokens('tok')).fetchReciprocalLinks('c1')).rejects.toThrow('unauthorized');
  });
});
