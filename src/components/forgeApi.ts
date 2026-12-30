// Shared client for the FORGE workspace read API.
//
// The FORGE endpoints are opt-in: the server only serves them when FORGE_API_TOKEN is
// set, and then requires that same token on every request. We present it via the
// Authorization header, sourced from VITE_FORGE_API_TOKEN (inlined by Vite at build
// time). Leave both unset to keep the panel in its honest offline (403) state.
const FORGE_TOKEN = import.meta.env.VITE_FORGE_API_TOKEN as string | undefined;

export function forgeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (FORGE_TOKEN && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${FORGE_TOKEN}`);
  }
  return fetch(url, { ...init, headers });
}