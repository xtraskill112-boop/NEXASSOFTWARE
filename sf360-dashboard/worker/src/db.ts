/** Cloudflare D1 storage for shipments, settings, addresses and webhook logs. */
import type { SfEnv } from "./config";
import { ApiError } from "./errors";
import { finalize, type Shipment } from "./model";
import type { Kind, StatusGroup } from "./shadowfax/status";

const DATE_FIELDS = ["createdAt", "updatedAt", "lastEventAt", "lastSyncedAt"] as const;

/** JSON → Shipment with Date objects restored. */
export function reviveShipment(raw: string): Shipment {
  const s = JSON.parse(raw) as Record<string, unknown>;
  for (const k of DATE_FIELDS) if (typeof s[k] === "string") s[k] = new Date(s[k] as string);
  const label = s.label as { expiresAt?: unknown } | null;
  if (label && typeof label.expiresAt === "string") label.expiresAt = new Date(label.expiresAt);
  const cancel = s.cancelRequested as { at?: unknown } | null;
  if (cancel && typeof cancel.at === "string") cancel.at = new Date(cancel.at);
  if (Array.isArray(s.history)) for (const h of s.history as { at: unknown }[]) if (typeof h.at === "string") h.at = new Date(h.at);
  return s as unknown as Shipment;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function columns(s: Shipment) {
  return [
    s.env,
    s.kind,
    s.clientOrderId,
    s.status,
    s.statusGroup,
    s.isActive ? 1 : 0,
    s.paymentMode,
    s.codAmount ?? 0,
    s.productValue ?? 0,
    s.customer?.name ?? null,
    (s.customer?.contact ?? "").replace(/\D/g, "") || null,
    (s.customer?.alternateContact ?? "").replace(/\D/g, "") || null,
    s.pickupDate,
    iso(s.createdAt),
    iso(s.updatedAt),
    iso(s.lastEventAt),
    iso(s.lastSyncedAt),
    JSON.stringify(s),
  ];
}

export async function getShipment(db: D1Database, awb: string): Promise<Shipment | null> {
  const row = await db.prepare("SELECT data FROM shipments WHERE awb = ?").bind(awb).first<{ data: string }>();
  return row ? reviveShipment(row.data) : null;
}

/**
 * The only way shipments are written. Optimistic concurrency on `version`, so a webhook and the
 * 2-hourly sync can never overwrite each other's update. Returning null from `mutate` changes nothing.
 */
export async function saveShipment(
  db: D1Database,
  awb: string,
  mutate: (current: Shipment | null) => Shipment | null,
): Promise<Shipment | null> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await db.prepare("SELECT data, version FROM shipments WHERE awb = ?").bind(awb).first<{ data: string; version: number }>();
    const current = row ? reviveShipment(row.data) : null;
    const next = mutate(current);
    if (!next) return current;
    const final = finalize({ ...next, updatedAt: next.updatedAt ?? new Date() });
    const cols = columns(final);
    const res = row
      ? await db
          .prepare(
            `UPDATE shipments SET env=?, kind=?, client_order_id=?, status=?, status_group=?, is_active=?, payment_mode=?,
             cod_amount=?, product_value=?, customer_name=?, customer_phone=?, customer_alt_phone=?, pickup_date=?,
             created_at=?, updated_at=?, last_event_at=?, last_synced_at=?, data=?, version=version+1
             WHERE awb=? AND version=?`,
          )
          .bind(...cols, awb, row.version)
          .run()
      : await db
          .prepare(
            `INSERT INTO shipments (env, kind, client_order_id, status, status_group, is_active, payment_mode, cod_amount,
             product_value, customer_name, customer_phone, customer_alt_phone, pickup_date, created_at, updated_at,
             last_event_at, last_synced_at, data, awb) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(awb) DO NOTHING`,
          )
          .bind(...cols, awb)
          .run();
    if (res.meta.changes === 1) return final;
  }
  throw new ApiError("unavailable", "The shipment was busy. Please try again.");
}

export interface ListFilter {
  kind: Kind;
  groups?: StatusGroup[];
  search?: string;
  /** YYYY-MM-DD, inclusive, booking date in India. */
  from?: string;
  to?: string;
  pickupDate?: string;
  limit: number;
  offset: number;
}

const istStart = (day: string) => new Date(`${day}T00:00:00+05:30`).toISOString();
const istEnd = (day: string) => new Date(new Date(`${day}T00:00:00+05:30`).getTime() + 86400_000).toISOString();
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listShipments(db: D1Database, env: SfEnv, f: ListFilter): Promise<Shipment[]> {
  const where = ["env = ?", "kind = ?"];
  const args: unknown[] = [env, f.kind];
  if (f.groups?.length) {
    where.push(`status_group IN (${f.groups.map(() => "?").join(",")})`);
    args.push(...f.groups);
  }
  if (f.pickupDate) {
    where.push("pickup_date = ?");
    args.push(f.pickupDate);
  }
  if (f.from) {
    where.push("created_at >= ?");
    args.push(istStart(f.from));
  }
  if (f.to) {
    where.push("created_at < ?");
    args.push(istEnd(f.to));
  }
  const term = (f.search ?? "").trim().toLowerCase();
  if (term) {
    const digits = term.replace(/\D/g, "");
    const isPhone = digits.length >= 6 && digits.length === term.replace(/[\s+()-]/g, "").length;
    if (isPhone) {
      const d = `%${likeEscape(digits.slice(-10))}%`;
      where.push("(customer_phone LIKE ? ESCAPE '\\' OR customer_alt_phone LIKE ? ESCAPE '\\')");
      args.push(d, d);
    } else {
      const t = `%${likeEscape(term)}%`;
      where.push(
        "(lower(awb) LIKE ? ESCAPE '\\' OR lower(coalesce(client_order_id,'')) LIKE ? ESCAPE '\\' OR lower(coalesce(customer_name,'')) LIKE ? ESCAPE '\\')",
      );
      args.push(t, t, t);
    }
  }
  const sql = `SELECT data FROM shipments WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  const res = await db
    .prepare(sql)
    .bind(...args, f.limit, f.offset)
    .all<{ data: string }>();
  return (res.results ?? []).map((r) => reviveShipment(r.data));
}

/** Dashboard numbers, computed straight from the table (always exact). */
export async function stats(db: D1Database, env: SfEnv): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const groups = await db
    .prepare("SELECT kind, status_group AS g, COUNT(*) AS c FROM shipments WHERE env = ? GROUP BY kind, status_group")
    .bind(env)
    .all<{ kind: string; g: string; c: number }>();
  for (const r of groups.results ?? []) {
    out[`${r.kind}_${r.g}`] = r.c;
    out[`${r.kind}_total`] = (out[`${r.kind}_total`] ?? 0) + r.c;
  }
  const pay = await db
    .prepare(
      `SELECT payment_mode AS m, COUNT(*) AS c, SUM(cod_amount) AS cod, SUM(product_value) AS val,
       SUM(CASE WHEN status_group = 'delivered' THEN cod_amount ELSE 0 END) AS codDelivered
       FROM shipments WHERE env = ? AND kind = 'forward' AND status_group != 'cancelled' GROUP BY payment_mode`,
    )
    .bind(env)
    .all<{ m: string | null; c: number; cod: number; val: number; codDelivered: number }>();
  for (const r of pay.results ?? []) {
    if (r.m === "cod") {
      out.cod_count = r.c;
      out.cod_amount = Math.round((r.cod ?? 0) * 100) / 100;
      out.cod_delivered_amount = Math.round((r.codDelivered ?? 0) * 100) / 100;
    } else {
      out.prepaid_count = (out.prepaid_count ?? 0) + r.c;
      out.prepaid_value = Math.round(((out.prepaid_value ?? 0) + (r.val ?? 0)) * 100) / 100;
    }
  }
  return out;
}

export async function activeForSync(db: D1Database, env: SfEnv, max: number) {
  const res = await db
    .prepare(
      "SELECT awb, kind, data FROM shipments WHERE env = ? AND is_active = 1 ORDER BY coalesce(last_synced_at, '') ASC LIMIT ?",
    )
    .bind(env, max)
    .all<{ awb: string; kind: Kind; data: string }>();
  return (res.results ?? []).map((r) => {
    const s = reviveShipment(r.data);
    return { awb: r.awb, kind: r.kind, returnType: s.returnType };
  });
}

export async function findByClientOrderId(db: D1Database, env: SfEnv, clientOrderId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT awb FROM shipments WHERE env = ? AND client_order_id = ? LIMIT 1")
    .bind(env, clientOrderId)
    .first<{ awb: string }>();
  return row?.awb ?? null;
}

/* ---------- settings & addresses ---------- */

export async function getSettings(db: D1Database): Promise<Record<string, unknown>> {
  const row = await db.prepare("SELECT data FROM settings WHERE id = 'app'").first<{ data: string }>();
  return row ? (JSON.parse(row.data) as Record<string, unknown>) : {};
}

export async function putSettings(db: D1Database, data: Record<string, unknown>) {
  await db
    .prepare("INSERT INTO settings (id, data, updated_at) VALUES ('app', ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
    .bind(JSON.stringify(data), new Date().toISOString())
    .run();
}

export async function listAddresses(db: D1Database) {
  const res = await db.prepare("SELECT id, data FROM addresses ORDER BY label").all<{ id: string; data: string }>();
  return (res.results ?? []).map((r) => ({ id: r.id, ...(JSON.parse(r.data) as Record<string, unknown>) }));
}

export async function putAddress(db: D1Database, id: string, data: Record<string, unknown> & { label: string }) {
  await db
    .prepare(
      "INSERT INTO addresses (id, label, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET label = excluded.label, data = excluded.data, updated_at = excluded.updated_at",
    )
    .bind(id, data.label, JSON.stringify(data), new Date().toISOString())
    .run();
}

export async function deleteAddress(db: D1Database, id: string) {
  await db.prepare("DELETE FROM addresses WHERE id = ?").bind(id).run();
}

/* ---------- webhook log & caches ---------- */

export async function logWebhook(
  db: D1Database,
  e: { env: SfEnv; awb: string | null; statusId: string | null; matched: boolean; payload: unknown },
) {
  await db
    .prepare("INSERT INTO webhook_events (env, received_at, awb, status_id, matched, payload) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(e.env, new Date().toISOString(), e.awb, e.statusId, e.matched ? 1 : 0, JSON.stringify(e.payload).slice(0, 20000))
    .run();
}

export async function recentWebhooks(db: D1Database, env: SfEnv, max: number) {
  const res = await db
    .prepare("SELECT id, awb, status_id AS statusId, matched, received_at AS receivedAt FROM webhook_events WHERE env = ? ORDER BY received_at DESC LIMIT ?")
    .bind(env, max)
    .all<{ id: number; awb: string | null; statusId: string | null; matched: number; receivedAt: string }>();
  return (res.results ?? []).map((r) => ({ ...r, matched: Boolean(r.matched) }));
}

export async function cachedTiers(db: D1Database, key: string, maxAgeMs: number): Promise<string[] | null> {
  const row = await db.prepare("SELECT tiers, checked_at FROM serviceability_cache WHERE key = ?").bind(key).first<{ tiers: string; checked_at: string }>();
  if (!row || Date.parse(row.checked_at) < Date.now() - maxAgeMs) return null;
  return JSON.parse(row.tiers) as string[];
}

export async function storeTiers(db: D1Database, key: string, tiers: string[]) {
  await db
    .prepare("INSERT INTO serviceability_cache (key, tiers, checked_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET tiers = excluded.tiers, checked_at = excluded.checked_at")
    .bind(key, JSON.stringify(tiers), new Date().toISOString())
    .run();
}

/** Housekeeping on every cron run: webhook logs older than 30 days, cache older than 7 days. */
export async function cleanup(db: D1Database) {
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM webhook_events WHERE received_at < ?").bind(new Date(now - 30 * 86400_000).toISOString()),
    db.prepare("DELETE FROM serviceability_cache WHERE checked_at < ?").bind(new Date(now - 7 * 86400_000).toISOString()),
  ]);
}
