/**
 * Backup status sync (cron every 2 hours). Shadowfax does not retry failed webhooks, so open
 * shipments are bulk-tracked (50 AWBs per call, as documented) and anything that changed is saved.
 * Cloudflare's free plan allows 50 outgoing calls per run, so at most 40 calls (2000 shipments) are made.
 */
import type { SfEnv } from "./config";
import * as store from "./db";
import { saveSnapshot } from "./handlers";
import { bulkTrackForward } from "./shadowfax/forward";
import { ShadowfaxError } from "./shadowfax/http";
import { bulkTrackReverse } from "./shadowfax/reverse";
import type { Kind } from "./shadowfax/status";

const MAX_CALLS = 40;

export async function syncActive(db: D1Database, env: SfEnv): Promise<{ checked: number; updated: number; stoppedEarly: boolean }> {
  const list = await store.activeForSync(db, env, MAX_CALLS * 50);
  const byKind: Record<Kind, typeof list> = { forward: [], reverse: [] };
  for (const s of list) byKind[s.kind].push(s);

  let calls = 0;
  let checked = 0;
  let updated = 0;
  for (const kind of ["forward", "reverse"] as Kind[]) {
    const items = byKind[kind];
    for (let i = 0; i < items.length; i += 50) {
      if (calls >= MAX_CALLS) return { checked, updated, stoppedEarly: true };
      const chunk = items.slice(i, i + 50);
      calls++;
      let snapshots;
      try {
        snapshots =
          kind === "forward"
            ? await bulkTrackForward(env, chunk.map((c) => c.awb))
            : await bulkTrackReverse(env, chunk.map((c) => c.awb), new Map(chunk.map((c) => [c.awb, c.returnType])));
      } catch (err) {
        if (err instanceof ShadowfaxError) {
          console.warn("Sync stopped: Shadowfax error", { kind: err.kind, status: err.status });
          return { checked, updated, stoppedEarly: true };
        }
        throw err;
      }
      checked += chunk.length;
      const seen = new Set<string>();
      for (const s of snapshots) {
        seen.add(s.awb);
        await saveSnapshot(db, s, kind, env);
        updated++;
      }
      const now = new Date();
      for (const c of chunk) {
        if (seen.has(c.awb)) continue;
        await store.saveShipment(db, c.awb, (cur) => (cur ? { ...cur, lastSyncedAt: now, syncError: "Not returned by bulk tracking" } : null));
      }
    }
  }
  return { checked, updated, stoppedEarly: false };
}
