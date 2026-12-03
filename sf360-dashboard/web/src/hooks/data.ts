import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, onDataChanged, type ListParams } from "../api";
import type { AppSettings, Kind, SavedAddress, Shipment, StatusGroup } from "../types";

/**
 * "Live" data without a paid backend: each hook polls the SF360 API while the page is open
 * (and visible), refreshes when the tab comes back into focus, and right after any change
 * made from this app.
 */
function usePolling<T>(load: () => Promise<T>, intervalMs: number, deps: unknown[]): { data: T | null; loading: boolean; error: string | null; reload: () => void } {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>({ data: null, loading: true, error: null });
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);

  const run = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await loadRef.current();
      if (mine === seq.current) setState({ data, loading: false, error: null });
    } catch (err) {
      if (mine === seq.current) setState((s) => ({ ...s, loading: false, error: errorMessage(err) }));
    }
  }, []);

  useEffect(() => {
    setState((s) => ({ ...s, loading: true, error: null }));
    void run();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void run();
    }, intervalMs);
    const onFocus = () => void run();
    window.addEventListener("focus", onFocus);
    const off = onDataChanged(() => void run());
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      off();
      seq.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ...state, reload: run };
}

export interface ShipmentFilter {
  kind: Kind;
  groups?: StatusGroup[];
  search?: string;
  /** YYYY-MM-DD, inclusive, by booking date in India. */
  from?: string;
  to?: string;
  pickupDate?: string;
}

export interface LiveList<T> {
  items: T[];
  loading: boolean;
  error: string | null;
}

export function toParams(f: ShipmentFilter, limit: number, offset = 0): ListParams {
  return {
    kind: f.kind,
    groups: f.groups,
    search: f.search?.trim() || undefined,
    from: f.from,
    to: f.to,
    pickupDate: f.pickupDate,
    limit,
    offset,
  };
}

/** Live list of shipments for a filter (refreshes every 15 s). */
export function useShipments(f: ShipmentFilter, max = 50): LiveList<Shipment> {
  const key = JSON.stringify(f);
  const { data, loading, error } = usePolling(async () => (await api.listShipments(toParams(f, max))).items, 15_000, [key, max]);
  return { items: data ?? [], loading: loading && !data, error };
}

export function useShipment(awb: string | undefined): { shipment: Shipment | null; loading: boolean; error: string | null } {
  const { data, loading, error } = usePolling(async () => (awb ? (await api.getShipment({ awb })).shipment : null), 10_000, [awb]);
  return { shipment: data ?? null, loading: loading && data === null, error };
}

export type Stats = Record<string, number>;

export function useStats(): { stats: Stats; loading: boolean } {
  const { data, loading } = usePolling(() => api.stats({}), 20_000, []);
  return { stats: data ?? {}, loading: loading && !data };
}

export const DEFAULT_SETTINGS: AppSettings = {
  supplyChain: "regular",
  defaultOrderType: "marketplace",
  defaultReturnType: "seller",
  defaultPickupId: null,
  defaultReturnId: null,
  pickupSlots: [],
  sellerGstin: null,
};

export function useSettings(): { settings: AppSettings; loading: boolean } {
  const { data, loading } = usePolling(() => api.getSettings({}), 120_000, []);
  return { settings: { ...DEFAULT_SETTINGS, ...(data ?? {}) }, loading: loading && !data };
}

export function useAddresses(): LiveList<SavedAddress> {
  const { data, loading, error } = usePolling(async () => (await api.listAddresses({})).items, 120_000, []);
  return { items: data ?? [], loading: loading && !data, error };
}

export function useRecentWebhooks() {
  const { data } = usePolling(async () => (await api.webhookLog({})).items, 30_000, []);
  return data ?? [];
}

export function useAddressMap(addresses: SavedAddress[]) {
  return useMemo(() => new Map(addresses.map((a) => [a.id, a])), [addresses]);
}
