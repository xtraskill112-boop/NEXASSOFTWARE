/**
 * SF360 API — a Cloudflare Worker (free plan).
 *   POST /api/<action>            app calls, Firebase ID token in "Authorization: Bearer"
 *   POST /api/shadowfax-webhook   Shadowfax status callbacks (shared key header)
 *   GET  /healthz
 *   cron every 2 hours            backup tracking sync + housekeeping
 * Every Shadowfax call happens here; the token is a Worker secret and never reaches the browser.
 */
import { assertOwner, parseAllowedEmails, verifyIdToken } from "./auth";
import { parseEnv } from "./config";
import * as store from "./db";
import { ApiError } from "./errors";
import { handlers, toApiError, type Ctx } from "./handlers";
import { configureShadowfax } from "./shadowfax/http";
import { syncActive } from "./sync";
import { handleWebhook } from "./webhook";

export interface Env {
  DB: D1Database;
  SHADOWFAX_API_TOKEN: string;
  SF_WEBHOOK_KEY: string;
  ALLOWED_EMAILS: string;
  FIREBASE_PROJECT_ID: string;
  SHADOWFAX_ENV: string;
  ALLOWED_ORIGINS: string;
  /** "true" only for local end-to-end tests (Auth emulator tokens, fake Shadowfax). Never set in production. */
  LOCAL_DEV?: string;
  MOCK_SHADOWFAX_URL?: string;
}

function setup(env: Env) {
  const local = env.LOCAL_DEV === "true";
  configureShadowfax({ token: env.SHADOWFAX_API_TOKEN ?? "", baseOverride: local ? env.MOCK_SHADOWFAX_URL : undefined });
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra },
  });
}

async function handleApi(request: Request, env: Env, action: string): Promise<Response> {
  const cors = corsHeaders(request, env);
  const handler = Object.prototype.hasOwnProperty.call(handlers, action) ? handlers[action] : undefined;
  if (!handler) return json(404, { error: { code: "not-found", message: "Unknown action" } }, cors);
  try {
    const auth = request.headers.get("Authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token) throw new ApiError("unauthenticated", "Please log in first.");
    const claims = await verifyIdToken(token, env.FIREBASE_PROJECT_ID, { allowUnsignedEmulatorTokens: env.LOCAL_DEV === "true" });
    const email = assertOwner(claims, parseAllowedEmails(env.ALLOWED_EMAILS ?? ""));
    let data: unknown = {};
    const text = await request.text();
    if (text.length > 1_000_000) throw new ApiError("invalid-argument", "Request too large.");
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new ApiError("invalid-argument", "Expected JSON.");
      }
    }
    const ctx: Ctx = { db: env.DB, env: parseEnv(env.SHADOWFAX_ENV), email, webhookKey: env.SF_WEBHOOK_KEY ?? "" };
    const result = await handler(ctx, data);
    return json(200, result ?? {}, cors);
  } catch (err) {
    const e = toApiError(err);
    return json(e.status, { error: { code: e.code, message: e.message, issues: e.details?.issues } }, cors);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    setup(env);
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    if (url.pathname === "/healthz") return json(200, { ok: true });
    if (url.pathname === "/api/shadowfax-webhook" || url.pathname === "/webhook") {
      if (request.method !== "POST") return json(405, { ok: false });
      return handleWebhook(request, env.DB, parseEnv(env.SHADOWFAX_ENV), env.SF_WEBHOOK_KEY ?? "");
    }
    const m = /^\/api\/([A-Za-z]+)$/.exec(url.pathname);
    if (m && request.method === "POST") return handleApi(request, env, m[1]);
    return json(404, { error: { code: "not-found", message: "Not found" } });
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    setup(env);
    ctx.waitUntil(
      (async () => {
        const result = await syncActive(env.DB, parseEnv(env.SHADOWFAX_ENV));
        await store.cleanup(env.DB);
        console.log("Shipment sync finished", result);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
