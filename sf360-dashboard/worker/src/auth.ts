/**
 * Verifies Firebase Auth ID tokens inside the Worker (no Admin SDK needed):
 * RS256 signature against Google's published keys, issuer/audience = the Firebase project,
 * expiry, verified e-mail, and the allow-list.
 */
import { ApiError } from "./errors";

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

interface Jwk extends JsonWebKey {
  kid: string;
}
let jwksCache: { keys: Map<string, CryptoKey>; expires: number } | null = null;

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodePart<T>(part: string): T {
  return JSON.parse(new TextDecoder().decode(b64urlDecode(part))) as T;
}

async function signingKey(kid: string, fetchImpl: typeof fetch): Promise<CryptoKey | undefined> {
  if (!jwksCache || jwksCache.expires < Date.now() || !jwksCache.keys.has(kid)) {
    const res = await fetchImpl(JWKS_URL);
    if (!res.ok) throw new ApiError("unavailable", "Could not load Google sign-in keys.");
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
    const { keys } = (await res.json()) as { keys: Jwk[] };
    const map = new Map<string, CryptoKey>();
    for (const k of keys) {
      map.set(k.kid, await crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    }
    jwksCache = { keys: map, expires: Date.now() + Math.min(maxAge, 6 * 3600) * 1000 };
  }
  return jwksCache.keys.get(kid);
}

export interface TokenClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
}

export async function verifyIdToken(
  token: string,
  projectId: string,
  opts: { allowUnsignedEmulatorTokens?: boolean; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<TokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new ApiError("unauthenticated", "Please log in again.");
  const header = decodePart<{ alg: string; kid?: string }>(parts[0]);
  const claims = decodePart<TokenClaims>(parts[1]);
  const now = Math.floor((opts.now ?? Date.now()) / 1000);

  if (header.alg === "none" && opts.allowUnsignedEmulatorTokens) {
    // Firebase Auth emulator tokens are unsigned. Only accepted when the Worker runs locally for tests.
  } else {
    if (header.alg !== "RS256" || !header.kid) throw new ApiError("unauthenticated", "Please log in again.");
    const key = await signingKey(header.kid, opts.fetchImpl ?? fetch);
    if (!key) throw new ApiError("unauthenticated", "Please log in again.");
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) throw new ApiError("unauthenticated", "Please log in again.");
  }
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new ApiError("unauthenticated", "This login is for another app.");
  }
  if (!claims.sub || claims.exp <= now || claims.iat > now + 300) {
    throw new ApiError("unauthenticated", "Your login expired. Please log in again.");
  }
  return claims;
}

export function parseAllowedEmails(raw: string): Set<string> {
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.includes("@")),
  );
}

/** Allow-list + verified e-mail. Returns the caller's e-mail. */
export function assertOwner(claims: TokenClaims, allowed: Set<string>): string {
  const email = (claims.email ?? "").toLowerCase();
  if (!email || !allowed.has(email)) {
    throw new ApiError("permission-denied", "This account is not allowed to use the dashboard.");
  }
  if (claims.email_verified !== true) {
    throw new ApiError("failed-precondition", "Please verify your e-mail address first.");
  }
  return email;
}
