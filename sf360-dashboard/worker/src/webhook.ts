/**
 * POST https://<worker>/api/shadowfax-webhook — register it (and the header from the app's Settings page)
 * in the SFX 360 portal → Integrations → Webhooks. Shadowfax waits 10 s and does not retry, so this answers fast.
 */
import type { SfEnv } from "./config";
import * as store from "./db";
import { applySnapshot, shipmentFromSnapshot } from "./model";
import { parseWebhook, type WebhookUpdate } from "./shadowfax/webhook-parse";
import type { TrackSnapshot } from "./shadowfax/types";

export function extractKey(headers: Headers): string | null {
  const raw = headers.get("x-sf360-key") ?? headers.get("authorization");
  if (!raw) return null;
  return raw.trim().replace(/^(token|bearer)\s+/i, "") || null;
}

/** Constant-time comparison. */
export function keysMatch(given: string | null, expected: string): boolean {
  if (!given || !expected) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected.trim());
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function applyWebhook(db: D1Database, env: SfEnv, update: WebhookUpdate, now: Date): Promise<string | null> {
  let awb = update.awb;
  if (!awb && update.clientOrderId) awb = await store.findByClientOrderId(db, env, update.clientOrderId);
  if (!awb || !/^[A-Za-z0-9]{4,40}$/.test(awb) || !update.event) return null;
  const snap: TrackSnapshot = {
    awb,
    clientOrderId: update.clientOrderId,
    statusId: update.event.statusId,
    statusDisplay: update.event.status,
    events: [update.event],
    trackUrl: null,
    paymentMode: null,
    codAmount: null,
    productValue: null,
    orderDate: null,
    deliveryCity: null,
    deliveryPincode: null,
    returnType: null,
  };
  await store.saveShipment(db, awb, (current) => {
    if (current && current.env !== env) return null;
    const base = current ? applySnapshot(current, snap, now) : shipmentFromSnapshot(snap, update.kind ?? "forward", env, now);
    return {
      ...base,
      riderName: update.riderName ?? base.riderName,
      riderContact: update.riderContact ?? base.riderContact,
      pod: update.recipientInfo ?? base.pod,
    };
  });
  return awb;
}

export async function handleWebhook(request: Request, db: D1Database, env: SfEnv, webhookKey: string): Promise<Response> {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (!keysMatch(extractKey(request.headers), webhookKey)) {
    console.warn("Webhook rejected: wrong or missing key");
    return json(401, { ok: false });
  }
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return json(400, { ok: false, error: "Expected a JSON body" });
  }
  const items = (Array.isArray(body) ? body : [body]).filter((b) => b && typeof b === "object").slice(0, 100);
  if (!items.length) return json(400, { ok: false, error: "Expected a JSON body" });
  const now = new Date();
  try {
    for (const item of items) {
      const update = parseWebhook(item, now);
      const awb = await applyWebhook(db, env, update, now);
      await store.logWebhook(db, { env, awb: awb ?? update.awb, statusId: update.event?.statusId ?? null, matched: Boolean(awb), payload: item });
    }
    return json(200, { ok: true });
  } catch (err) {
    console.error("Webhook processing failed", err instanceof Error ? err.message : String(err));
    // 500 makes Shadowfax retry once.
    return json(500, { ok: false });
  }
}
