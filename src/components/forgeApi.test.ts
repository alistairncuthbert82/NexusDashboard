import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

// forgeApi reads VITE_FORGE_API_TOKEN at import time, so we stub the env and
// import the module lazily (after the stub) to control the token it sees.
describe('forgeFetch', () => {
  const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => {
    return new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  let forgeFetch: (url: string, init?: RequestInit) => Promise<Response>;

  beforeAll(async () => {
    vi.stubEnv('VITE_FORGE_API_TOKEN', 'test-forge-token');
    vi.stubGlobal('fetch', fetchMock);
    forgeFetch = (await import('./forgeApi')).forgeFetch;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('attaches the configured token as a Bearer Authorization header', async () => {
    await forgeFetch('/api/forge/projects');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/forge/projects');
    expect(new Headers(init.headers ?? []).get('Authorization')).toBe('Bearer test-forge-token');
  });

  it('preserves an Authorization header the caller already set', async () => {
    fetchMock.mockClear();

    await forgeFetch('/api/forge/projects', { headers: { Authorization: 'Bearer caller-token' } });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers ?? []).get('Authorization')).toBe('Bearer caller-token');
  });
});