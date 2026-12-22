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
    const fetchMock = respond(200, { cards: [] });
    await createBackendClient(tokens('tok123')).searchCards('abc');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://backend.test/api/v1/cards/search?q=abc');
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
    await expect(createBackendClient(source).getLinks('AAAAaaaa')).rejects.toThrow('forbidden');
    expect(source.clearToken).not.toHaveBeenCalled();
  });

  it('tells a member outside the workspace apart from an unreadable card', async () => {
    respond(403, { error: { code: 'forbidden-workspace' } });
    await expect(createBackendClient(tokens('tok')).searchCards('abc')).rejects.toThrow('forbidden-workspace');
  });

  it('reads the links of a card and maps them for rendering', async () => {
    const fetchMock = respond(200, {
      card: { id: 'c1', shortLink: 'AAAAaaaa' },
      links: [
        {
          target: { id: 'c2', shortLink: 'BBBBbbbb', url: 'https://trello.com/c/BBBBbbbb' },
          relation: 'isBlockedBy',
          createdAt: '2026-12-01T00:00:00.000Z',
          createdBy: { id: 'm1', fullName: 'Alice' },
          card: { id: 'c2', name: 'B' },
          boardName: 'Board',
          listName: 'DONE',
          error: null,
        },
        { target: { id: 'c3', shortLink: null, url: null }, relation: 'relatesTo', createdAt: 'x', createdBy: null, card: null, error: 'forbidden' },
      ],
    });
    const { links, deletions } = await createBackendClient(tokens('tok')).getLinks('c1');
    expect(deletions).toEqual([]);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://backend.test/api/v1/cards/c1/links?resolve=true');
    expect(links).toEqual([
      {
        link: { id: 'c2', shortLink: 'BBBBbbbb', url: 'https://trello.com/c/BBBBbbbb', relation: 'isBlockedBy', createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'Alice' },
        card: { id: 'c2', name: 'B' },
        boardName: 'Board',
        listName: 'DONE',
      },
      { link: { id: 'c3', shortLink: '', url: '', relation: 'relatesTo', createdAt: 'x' }, error: 'forbidden' },
    ]);
  });

  it('reports a different existing relation as a conflict, and replaces it on request', async () => {
    const link = { target: { id: 'c2', shortLink: 'BBBBbbbb', url: null }, relation: 'blocks', createdAt: 'x', createdBy: null };
    const fetchMock = respond(409, { error: { code: 'link-exists' }, link });
    const client = createBackendClient(tokens('tok'));
    const conflict = await client.putLink('c1', 'BBBBbbbb', 'relatesTo');
    expect(conflict.outcome).toBe('conflict');
    expect(conflict.link.link.relation).toBe('blocks');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://backend.test/api/v1/cards/c1/links/BBBBbbbb');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ relation: 'relatesTo' });

    respond(200, { link: { ...link, relation: 'relatesTo' }, replaced: true });
    expect((await client.putLink('c1', 'BBBBbbbb', 'relatesTo', true)).outcome).toBe('replaced');
    respond(201, { link, created: true });
    expect((await client.putLink('c1', 'BBBBbbbb', 'blocks')).outcome).toBe('created');
    respond(200, { link, created: false });
    expect((await client.putLink('c1', 'BBBBbbbb', 'blocks')).outcome).toBe('unchanged');
  });

  it('turns a 400 into its error code', async () => {
    respond(400, { error: { code: 'self-link' } });
    await expect(createBackendClient(tokens('tok')).putLink('c1', 'c1', 'blocks')).rejects.toThrow('self-link');
  });

  it('deletes a link (204 without body)', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createBackendClient(tokens('tok')).deleteLink('c1', 'c2')).resolves.toBeUndefined();
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('DELETE');
  });

});
