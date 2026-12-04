/**
 * Everything the app can ask the API to do. Each handler gets an already-authenticated context
 * and validates its own input before talking to Shadowfax.
 */
import { z } from "zod";
import { PANEL_URL, type SfEnv } from "./config";
import * as store from "./db";
import { ApiError } from "./errors";
import { addHistory, applySnapshot, shipmentFromForward, shipmentFromReverse, shipmentFromSnapshot, type Shipment } from "./model";
import {
  buildUpdateBody,
  cancelForwardOrder,
  createForwardOrder,
  fetchPod,
  generateLabel,
  rateQuote,
  trackForward,
  updateOrder,
} from "./shadowfax/forward";
import { ShadowfaxError } from "./shadowfax/http";
import { cancelReverseOrder, createReverseOrder, trackReverse } from "./shadowfax/reverse";
import { evaluateLeg, fetchTiers, legsFor } from "./shadowfax/serviceability";
import { STATUS_GROUPS, type Kind } from "./shadowfax/status";
import type { TrackSnapshot } from "./shadowfax/types";
import {
  awbOnlySchema,
  bulkSchema,
  cancelSchema,
  forwardOrderSchema,
  issueList,
  labelSchema,
  ndrSchema,
  parseInput,
  rateSchema,
  reverseOrderSchema,
  serviceabilitySchema,
  stripNulls,
  updateSchema,
  type ForwardOrderInput,
} from "./validation";

export interface Ctx {
  db: D1Database;
  env: SfEnv;
  email: string;
  webhookKey: string;
}

/** Shadowfax failures → API errors the app can show. */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ShadowfaxError) {
    switch (err.kind) {
      case "auth":
        return new ApiError("failed-precondition", err.message);
      case "forbidden":
        return new ApiError("permission-denied", err.message);
      case "throttled":
        return new ApiError("resource-exhausted", err.message);
      default:
        return new ApiError("unavailable", err.message);
    }
  }
  console.error("Unexpected error", err instanceof Error ? err.message : String(err));
  return new ApiError("internal", "Something went wrong. Please try again.");
}

async function ownShipment(ctx: Ctx, awb: string): Promise<Shipment> {
  const s = await store.getShipment(ctx.db, awb);
  if (!s) throw new ApiError("not-found", "This shipment is not in the dashboard yet. Use Refresh to import it.");
  if (s.env !== ctx.env) {
    throw new ApiError("failed-precondition", `This shipment was booked on ${s.env}; the app is now connected to ${ctx.env}.`);
  }
  return s;
}

async function recordAction(ctx: Ctx, awb: string, action: string, detail: string, patch?: (s: Shipment) => Shipment) {
  const now = new Date();
  return store.saveShipment(ctx.db, awb, (cur) => {
    if (!cur) return null;
    const updated = patch ? patch(cur) : cur;
    return addHistory({ ...updated, updatedAt: now }, ctx.email, action, detail, now);
  });
}

/* ---------- shared operations (also used by webhook + sync) ---------- */

export async function saveSnapshot(db: D1Database, snap: TrackSnapshot, kind: Kind, env: SfEnv, synced = true) {
  const now = new Date();
  return store.saveShipment(db, snap.awb, (current) => {
    if (current && current.env !== env) return null;
    const next = current ? applySnapshot(current, snap, now) : shipmentFromSnapshot(snap, kind, env, now);
    return synced ? { ...next, lastSyncedAt: now, syncError: null } : next;
  });
}

export async function refreshFromShadowfax(db: D1Database, env: SfEnv, awb: string, kindHint?: Kind) {
  const existing = await store.getShipment(db, awb);
  if (existing && existing.env !== env) {
    return { ok: false as const, message: `This shipment belongs to the ${existing.env} environment; the app is now on ${env}.` };
  }
  const kinds: Kind[] = existing ? [existing.kind] : kindHint ? [kindHint] : ["forward", "reverse"];
  let message = "Shipment not found at Shadowfax.";
  for (const kind of kinds) {
    const res = kind === "reverse" ? await trackReverse(env, awb, existing?.returnType ?? null) : await trackForward(env, awb);
    if (!res.ok) {
      message = res.message;
      continue;
    }
    const saved = await saveSnapshot(db, res.snapshot, kind, env);
    return { ok: true as const, shipment: saved as Shipment };
  }
  if (existing) {
    await store.saveShipment(db, awb, (cur) => (cur ? { ...cur, lastSyncedAt: new Date(), syncError: message } : null));
  }
  return { ok: false as const, message };
}

type BookResult =
  | { ok: true; awb: string; duplicate: false }
  | { ok: false; duplicate: true; awb: string; errors: string[] }
  | { ok: false; duplicate: false; errors: string[] };

async function bookForward(ctx: Ctx, order: ForwardOrderInput, source: "app" | "bulk"): Promise<BookResult> {
  const result = await createForwardOrder(ctx.env, order);
  const now = new Date();
  if (result.ok) {
    await store.saveShipment(ctx.db, result.awb, (current) => {
      const fresh = shipmentFromForward(order, result.awb, result.data, { env: ctx.env, now, by: ctx.email, source });
      return current ? { ...fresh, events: current.events, createdAt: current.createdAt } : fresh;
    });
    return { ok: true, awb: result.awb, duplicate: false };
  }
  if (result.duplicateAwb) {
    const awb = result.duplicateAwb;
    if (!(await store.getShipment(ctx.db, awb))) {
      await store.saveShipment(ctx.db, awb, (cur) => cur ?? shipmentFromForward(order, awb, {}, { env: ctx.env, now, by: ctx.email, source }));
      await refreshFromShadowfax(ctx.db, ctx.env, awb, "forward").catch(() => undefined);
    }
    return { ok: false, duplicate: true, awb, errors: result.errors };
  }
  return { ok: false, duplicate: false, errors: result.errors };
}

/* ---------- input schemas for read endpoints ---------- */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const listSchema = z.object({
  kind: z.enum(["forward", "reverse"]),
  groups: z.array(z.enum(STATUS_GROUPS as [string, ...string[]])).max(10).optional(),
  search: z.string().trim().max(100).optional(),
  from: day.optional(),
  to: day.optional(),
  pickupDate: day.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const settingsSchema = z.object({
  supplyChain: z.enum(["regular", "surface"]).default("regular"),
  defaultOrderType: z.enum(["marketplace", "warehouse"]).default("marketplace"),
  defaultReturnType: z.enum(["seller", "origin"]).default("seller"),
  defaultPickupId: z.string().max(40).nullable().optional(),
  defaultReturnId: z.string().max(40).nullable().optional(),
  pickupSlots: z.array(z.string().trim().min(1).max(50)).max(10).default([]),
  sellerGstin: z.string().trim().max(50).nullable().optional(),
});

const phoneOpt = z
  .string()
  .transform((s) => s.replace(/[\s()-]/g, ""))
  .pipe(z.string().regex(/^\+?[0-9]{10,13}$/, "Phone must be 10-14 digits"))
  .optional();
const addressSchema = z.object({
  id: z.string().max(40).optional(),
  label: z.string().trim().min(1, "Required").max(60),
  name: z.string().trim().max(100).optional(),
  contact: phoneOpt,
  alternateContact: phoneOpt,
  address1: z.string().trim().min(1, "Required").max(500),
  address2: z.string().trim().max(250).optional(),
  city: z.string().trim().min(1, "Required").max(50),
  state: z.string().trim().max(40).optional(),
  pincode: z.coerce.number().int().min(100000, "6-digit pincode").max(999999, "6-digit pincode"),
  email: z.email().max(100).optional(),
  uniqueCode: z.string().trim().max(255).optional(),
});

/* ---------- handlers ---------- */

type Handler = (ctx: Ctx, data: unknown) => Promise<unknown>;

export const handlers: Record<string, Handler> = {
  appInfo: async (ctx) => ({ email: ctx.email, env: ctx.env, panelUrl: PANEL_URL }),

  stats: async (ctx) => store.stats(ctx.db, ctx.env),

  listShipments: async (ctx, data) => {
    const f = parseInput(listSchema, data);
    return { items: await store.listShipments(ctx.db, ctx.env, f as store.ListFilter) };
  },

  getShipment: async (ctx, data) => {
    const { awb } = parseInput(awbOnlySchema, data);
    return { shipment: await store.getShipment(ctx.db, awb) };
  },

  checkServiceability: async (ctx, data) => {
    const input = parseInput(serviceabilitySchema, data);
    const settings = parseInput(settingsSchema, await store.getSettings(ctx.db));
    const legs = legsFor(input);
    const results = [];
    for (const leg of legs) {
      // Coverage changes rarely; the docs recommend caching. 12 hours.
      const key = `${ctx.env}_${leg.service}_${leg.pincode}`;
      let tiers = await store.cachedTiers(ctx.db, key, 12 * 3600_000);
      if (!tiers) {
        tiers = await fetchTiers(ctx.env, leg.service, leg.pincode);
        await store.storeTiers(ctx.db, key, tiers);
      }
      results.push(evaluateLeg(leg, tiers, settings.supplyChain));
    }
    return { supplyChain: settings.supplyChain, legs: results, serviceable: results.every((r) => r.serviceable) };
  },

  getRate: async (ctx, data) => rateQuote(ctx.env, parseInput(rateSchema, data)),

  createShipment: async (ctx, data) => bookForward(ctx, parseInput(forwardOrderSchema, data), "app"),

  /** One small batch of a bulk upload; the app sends the file 20 orders at a time and shows progress. */
  bulkCreate: async (ctx, data) => {
    const { orders } = parseInput(bulkSchema, data);
    const results = [];
    for (const raw of orders) {
      const parsed = forwardOrderSchema.safeParse(stripNulls(raw));
      const clientOrderId = raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).clientOrderId === "string" ? String((raw as Record<string, unknown>).clientOrderId) : null;
      if (!parsed.success) {
        results.push({ ok: false, clientOrderId, awb: null, message: issueList(parsed.error).map((x) => (x.path ? `${x.path}: ${x.message}` : x.message)).join("; ") });
        continue;
      }
      try {
        const r = await bookForward(ctx, parsed.data, "bulk");
        results.push(r.ok ? { ok: true, clientOrderId, awb: r.awb, message: "Booked" } : { ok: false, clientOrderId, awb: r.duplicate ? r.awb : null, message: r.errors.join("; ") });
      } catch (err) {
        const e = toApiError(err);
        results.push({ ok: false, clientOrderId, awb: null, message: e.message });
        if (e.code === "resource-exhausted" || e.code === "failed-precondition" || e.code === "permission-denied") {
          return { results, stopped: e.message };
        }
      }
    }
    return { results, stopped: null };
  },

  createReturn: async (ctx, data) => {
    const order = parseInput(reverseOrderSchema, data);
    const result = await createReverseOrder(ctx.env, order);
    if (!result.ok) return { ok: false, errors: result.errors };
    const now = new Date();
    await store.saveShipment(ctx.db, result.awb, (current) => {
      const fresh = shipmentFromReverse(order, result.awb, result.data, { env: ctx.env, now, by: ctx.email });
      return current ? { ...fresh, events: current.events, createdAt: current.createdAt } : fresh;
    });
    return { ok: true, awb: result.awb };
  },

  refreshShipment: async (ctx, data) => {
    const { awb } = parseInput(awbOnlySchema, data);
    const r = await refreshFromShadowfax(ctx.db, ctx.env, awb);
    return r.ok ? { ok: true, status: r.shipment.statusDisplay } : { ok: false, message: r.message };
  },

  updateShipment: async (ctx, data) => {
    const input = parseInput(updateSchema, data);
    const s = await ownShipment(ctx, input.awb);
    if (!s.isActive) throw new ApiError("failed-precondition", "This shipment is closed and cannot be edited.");
    const body = buildUpdateBody(input);
    const r = await updateOrder(s.env, body);
    if (!r.ok) return { ok: false, message: r.message };
    const changed = Object.keys(body).filter((k) => k !== "awb_number").join(", ");
    await recordAction(ctx, s.awb, "update_requested", `Sent: ${changed}. Shadowfax: ${r.message}`, (cur) => {
      const target = cur.kind === "reverse" ? input.pickup : input.delivery;
      const customer = { ...cur.customer };
      if (target?.contact) customer.contact = target.contact;
      if (target?.alternateContact) customer.alternateContact = target.alternateContact;
      if (target?.address) customer.address1 = target.address;
      if (target?.pincode) customer.pincode = target.pincode;
      const pickup = cur.kind === "forward" && cur.pickup && input.pickup ? { ...cur.pickup } : cur.pickup;
      if (pickup && cur.kind === "forward" && input.pickup) {
        if (input.pickup.contact) pickup.contact = input.pickup.contact;
        if (input.pickup.address) pickup.address1 = input.pickup.address;
        if (input.pickup.pincode) pickup.pincode = input.pickup.pincode;
      }
      return {
        ...cur,
        customer,
        pickup,
        codAmount: input.order?.codAmount ?? cur.codAmount,
        paymentMode: input.order?.codAmount === 0 && cur.paymentMode === "cod" ? "prepaid" : cur.paymentMode,
        weightKg: input.order?.actualWeightKg ?? cur.weightKg,
      };
    });
    return { ok: true, message: r.message };
  },

  ndrAction: async (ctx, data) => {
    const input = parseInput(ndrSchema, data);
    const s = await ownShipment(ctx, input.awb);
    if (s.kind !== "forward") throw new ApiError("failed-precondition", "NDR actions are only for forward shipments.");
    const r = await updateOrder(s.env, buildUpdateBody({ awb: s.awb, delivery: input.delivery }, input.action));
    if (!r.ok) return { ok: false, message: r.message };
    const label = input.action === "reopen_ndr" ? "Re-attempt delivery" : input.action === "rts" ? "Return to seller" : "Return to origin";
    await recordAction(ctx, s.awb, "ndr_action", `${label} requested. Shadowfax: ${r.message}`);
    return { ok: true, message: r.message };
  },

  cancelShipment: async (ctx, data) => {
    const input = parseInput(cancelSchema, data);
    const s = await ownShipment(ctx, input.awb);
    if (!s.isActive) throw new ApiError("failed-precondition", "This shipment is already closed.");
    const r = s.kind === "reverse" ? await cancelReverseOrder(s.env, s.awb, input.remarks) : await cancelForwardOrder(s.env, s.awb, input.remarks);
    if (!r.ok) return { ok: false, message: r.message };
    await recordAction(ctx, s.awb, "cancel_requested", `${input.remarks} — Shadowfax: ${r.message}`, (cur) => ({
      ...cur,
      cancelRequested: { at: new Date(), message: r.message, queued: r.queued },
    }));
    await refreshFromShadowfax(ctx.db, ctx.env, s.awb).catch(() => undefined);
    return { ok: true, queued: r.queued, message: r.message };
  },

  getLabel: async (ctx, data) => {
    const input = parseInput(labelSchema, data);
    const s = await ownShipment(ctx, input.awb);
    if (s.kind !== "forward") throw new ApiError("failed-precondition", "Shadowfax labels are only available for forward orders.");
    if (s.label && s.label.fileType === input.fileType && s.label.expiresAt.getTime() > Date.now()) {
      return { ok: true, url: s.label.url, cached: true };
    }
    const r = await generateLabel(s.env, s.awb, input.fileType);
    if (!r.ok) return { ok: false, message: r.message };
    const expiresAt = new Date(Date.now() + 47 * 3600_000);
    await recordAction(ctx, s.awb, "label", `Label generated (${input.fileType})`, (cur) => ({
      ...cur,
      label: { url: r.url, fileType: input.fileType, expiresAt },
    }));
    return { ok: true, url: r.url, cached: false };
  },

  getPod: async (ctx, data) => {
    const { awb } = parseInput(awbOnlySchema, data);
    const s = await ownShipment(ctx, awb);
    const r = await fetchPod(s.env, s.awb);
    if (!r.ok) return { ok: false, message: r.message };
    if (r.pod) await store.saveShipment(ctx.db, s.awb, (cur) => (cur ? { ...cur, pod: r.pod } : null));
    return { ok: true, pod: r.pod };
  },

  getSettings: async (ctx) => parseInput(settingsSchema, await store.getSettings(ctx.db)),

  saveSettings: async (ctx, data) => {
    const s = parseInput(settingsSchema, data);
    await store.putSettings(ctx.db, s);
    return s;
  },

  listAddresses: async (ctx) => ({ items: await store.listAddresses(ctx.db) }),

  saveAddress: async (ctx, data) => {
    const { id, ...a } = parseInput(addressSchema, data);
    const key = id && /^[A-Za-z0-9-]{6,40}$/.test(id) ? id : crypto.randomUUID();
    await store.putAddress(ctx.db, key, a);
    return { id: key };
  },

  deleteAddress: async (ctx, data) => {
    const { id } = parseInput(z.object({ id: z.string().min(1).max(40) }), data);
    await store.deleteAddress(ctx.db, id);
    return { ok: true };
  },

  webhookLog: async (ctx) => ({ items: await store.recentWebhooks(ctx.db, ctx.env, 5) }),

  /** The header Shadowfax must send with webhook calls, to paste in the SFX 360 portal. */
  getWebhookInfo: async (ctx) => ({ headerName: "Authorization", headerValue: `Token ${ctx.webhookKey}`, path: "/api/shadowfax-webhook" }),
};
