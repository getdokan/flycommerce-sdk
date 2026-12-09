import type { SessionTokenPayload } from './types.js';

export const DEFAULT_JWKS_URL = 'https://app.flycommerce.com/.well-known/jwks.json';

type Jwk = { kty?: string; kid?: string; use?: string; alg?: string; n?: string; e?: string };

const keySets = new Map<string, Promise<Jwk[]>>();
const KEYS_TIMEOUT_MS = 5000;

/** The token failed a check, so whoever sent it is not the dashboard; any other failure may pass. */
export class TokenRejected extends Error {}

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('timed out')), ms);
  return controller.signal;
}

function bytes(part: string): Uint8Array<ArrayBuffer> {
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4);
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function json(part: string): any {
  return JSON.parse(new TextDecoder().decode(bytes(part)));
}

function keysFrom(url: string, refetch: boolean): Promise<Jwk[]> {
  const cached = keySets.get(url);
  if (cached && !refetch) return cached;

  // A refetch is for a rotated key, which the browser's cached copy of the set may not have yet.
  const keys = fetch(url, { credentials: 'omit', cache: refetch ? 'no-cache' : 'default', signal: timeoutSignal(KEYS_TIMEOUT_MS) })
    .then((response) => {
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return response.json();
    })
    .then((set: { keys?: unknown }) => {
      if (!Array.isArray(set?.keys) || set.keys.length === 0) throw new Error(`${url} holds no keys`);
      return set.keys as Jwk[];
    })
    .catch((error: Error) => {
      throw new Error(`could not read the keys at ${url}: ${error.message}`);
    });

  keySets.set(url, keys);
  keys.catch(() => {
    if (keySets.get(url) === keys) keySets.delete(url);
  });

  return keys;
}

function keyFor(all: Jwk[], kid: string): Jwk | undefined {
  const keys = all.filter(
    (key) => key.kty === 'RSA' && (key.use === undefined || key.use === 'sig') && (key.alg === undefined || key.alg === 'RS256')
  );

  return keys.find((key) => key.kid === kid);
}

/** The claims of a session token signed by a key in the set at `jwksUrl`; throws for anything else. */
export async function verifiedClaims(token: string, jwksUrl: string): Promise<SessionTokenPayload> {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) throw new TokenRejected('the session token is not a JWT');

  const [rawHeader, rawPayload, rawSignature] = parts;
  let header: { alg?: string; kid?: string };
  let payload: SessionTokenPayload;
  let signature: Uint8Array<ArrayBuffer>;

  try {
    header = json(rawHeader);
    payload = json(rawPayload);
    signature = bytes(rawSignature);
  } catch {
    throw new TokenRejected('the session token is not a JWT');
  }

  if (header?.alg !== 'RS256') throw new TokenRejected(`the session token is signed with ${header?.alg}, not RS256`);
  // FlyCommerce always names its key, so a token that doesn't is not one of its.
  if (typeof header.kid !== 'string') throw new TokenRejected('the session token names no key');

  // Not a rejection: a key just rotated in may not be published everywhere yet.
  const jwk = keyFor(await keysFrom(jwksUrl, false), header.kid) ?? keyFor(await keysFrom(jwksUrl, true), header.kid);
  if (!jwk?.n || !jwk.e) throw new Error(`no key in ${jwksUrl} signs this session token`);

  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, algorithm, false, [
    'verify',
  ]);
  const signed = new TextEncoder().encode(`${rawHeader}.${rawPayload}`);

  if (!(await crypto.subtle.verify(algorithm, key, signature, signed))) {
    throw new TokenRejected('the session token signature does not verify');
  }

  return payload;
}

/** Testing helper: forget every key set fetched in the browser. */
export function clearDashboardKeys(): void {
  keySets.clear();
}
