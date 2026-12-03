import { auth } from "./firebase";
import type { AppInfo, AppSettings, SavedAddress, Shipment, StatusGroup } from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

/** Error returned by the SF360 API: { error: { code, message, issues? } }. */
export class ApiCallError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly issues: { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = "ApiCallError";
  }
}

/** Listeners refresh their data after any change made from this app. */
type Listener = () => void;
const listeners = new Set<Listener>();
export function onDataChanged(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
export function notifyDataChanged() {
  for (const l of listeners) l();
}

async function post<Res>(name: string, data: unknown, timeoutMs: number): Promise<Res> {
  const user = auth.currentUser;
  if (!user) throw new ApiCallError("unauthenticated", "Please log in first.");
  const token = await user.getIdToken();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/${name}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(data ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    throw new ApiCallError(
      timedOut ? "deadline-exceeded" : "unavailable",
      timedOut ? "This is taking too long. Check the list in a minute — it may still have gone through." : "Could not reach the server. Check your internet connection.",
    );
  }
  const body = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; issues?: { path: string; message: string }[] } };
  if (!res.ok || body.error) {
    throw new ApiCallError(body.error?.code ?? String(res.status), body.error?.message ?? `Server error (${res.status})`, body.error?.issues ?? []);
  }
  return body as Res;
}

function call<Req, Res>(name: string, timeout = 70_000, mutates = false) {
  return async (data: Req): Promise<Res> => {
    const result = await post<Res>(name, data, timeout);
    if (mutates) notifyDataChanged();
    return result;
  };
}

export interface AddressPayload {
  name?: string;
  contact?: string;
  alternateContact?: string;
  address1: string;
  address2?: string;
  city: string;
  state?: string;
  pincode: string | number;
  email?: string;
  uniqueCode?: string;
}

export interface ForwardOrderPayload {
  orderType: "marketplace" | "warehouse";
  clientOrderId: string;
  paymentMode: "prepaid" | "cod";
  codAmount: number | string;
  productValue: number | string;
  totalAmount?: number | string;
  actualWeightKg?: number | string;
  volumetricWeightKg?: number | string;
  ewayBill?: string;
  sellerGstin?: string;
  customer: AddressPayload & { name: string; contact: string; locationType?: "residential" | "commercial" };
  pickup: AddressPayload & { pickupDate?: string; pickupSlot?: string };
  returnType: "seller" | "origin";
  returnAddress: AddressPayload;
  products: { name: string; skuId: string; price: number | string; quantity?: number | string; category?: string; hsnCode?: string; invoiceNo?: string }[];
}

export interface ReverseOrderPayload {
  clientOrderId: string;
  customer: AddressPayload & { name: string; contact: string };
  returnType: "seller" | "origin";
  returnAddress: AddressPayload;
  price?: number | string;
  totalAmount?: number | string;
  ewayBill?: string;
  actualWeightKg?: number | string;
  items: { name: string; price: number | string; skuId?: string; returnReason?: string; qcRequired?: boolean; quantity?: number | string; brand?: string; category?: string; color?: string; size?: string }[];
}

export type BookResult =
  | { ok: true; awb: string; duplicate: false }
  | { ok: false; duplicate: true; awb: string; errors: string[] }
  | { ok: false; duplicate: false; errors: string[] };

export interface LegResult {
  leg: "pickup" | "delivery" | "return";
  service: string;
  pincode: number;
  tiers: string[];
  expectedTier: string;
  serviceable: boolean;
}

export interface ServiceabilityResult {
  supplyChain: "regular" | "surface";
  legs: LegResult[];
  serviceable: boolean;
}

export interface RateQuote {
  available: boolean;
  message: string;
  zone: string | null;
  shippingRate: number | null;
  gst: number | null;
}

type Msg = { ok: boolean; message: string };

export interface ListParams {
  kind: "forward" | "reverse";
  groups?: StatusGroup[];
  search?: string;
  from?: string;
  to?: string;
  pickupDate?: string;
  limit?: number;
  offset?: number;
}

export interface BulkRowResult {
  ok: boolean;
  clientOrderId: string | null;
  awb: string | null;
  message: string;
}

export const api = {
  appInfo: call<Record<string, never>, AppInfo>("appInfo"),
  stats: call<Record<string, never>, Record<string, number>>("stats"),
  listShipments: call<ListParams, { items: Shipment[] }>("listShipments"),
  getShipment: call<{ awb: string }, { shipment: Shipment | null }>("getShipment"),
  checkServiceability: call<
    {
      kind: "forward" | "reverse";
      orderType?: "marketplace" | "warehouse";
      returnType?: "seller" | "origin";
      pickupPincode?: string | number;
      customerPincode: string | number;
      returnPincode?: string | number;
    },
    ServiceabilityResult
  >("checkServiceability"),
  getRate: call<{ originPincode: string | number; destinationPincode: string | number; service: "forward" | "reverse" | "reverse_qc"; weightKg?: number | string }, RateQuote>("getRate"),
  createShipment: call<ForwardOrderPayload, BookResult>("createShipment", 70_000, true),
  createReturn: call<ReverseOrderPayload, { ok: true; awb: string } | { ok: false; errors: string[] }>("createReturn", 70_000, true),
  /** Up to 20 orders per call; the bulk page sends a file batch by batch. */
  bulkCreate: call<{ orders: ForwardOrderPayload[] }, { results: BulkRowResult[]; stopped: string | null }>("bulkCreate", 120_000, true),
  refreshShipment: call<{ awb: string }, { ok: boolean; status?: string; message?: string }>("refreshShipment", 70_000, true),
  updateShipment: call<
    {
      awb: string;
      delivery?: { contact?: string; alternateContact?: string; address?: string; pincode?: string | number };
      pickup?: { contact?: string; alternateContact?: string; address?: string; pincode?: string | number };
      returnDetails?: { contact?: string; address?: string; pincode?: string | number; email?: string };
      order?: { codAmount?: number | string; ewayBillNumber?: string; invoiceNumber?: string; actualWeightKg?: number | string };
    },
    Msg
  >("updateShipment", 70_000, true),
  ndrAction: call<{ awb: string; action: "reopen_ndr" | "rts" | "rto"; delivery?: { contact?: string; address?: string; pincode?: string | number } }, Msg>(
    "ndrAction",
    70_000,
    true,
  ),
  cancelShipment: call<{ awb: string; remarks: string }, Msg & { queued?: boolean }>("cancelShipment", 70_000, true),
  getLabel: call<{ awb: string; fileType: "pdf" | "prn" }, { ok: true; url: string; cached: boolean } | { ok: false; message: string }>("getLabel", 70_000, true),
  getPod: call<{ awb: string }, { ok: true; pod: Record<string, unknown> | null } | { ok: false; message: string }>("getPod", 70_000, true),
  getSettings: call<Record<string, never>, AppSettings>("getSettings"),
  saveSettings: call<AppSettings, AppSettings>("saveSettings", 30_000, true),
  listAddresses: call<Record<string, never>, { items: SavedAddress[] }>("listAddresses"),
  saveAddress: call<Partial<SavedAddress> & { label: string; address1: string; city: string; pincode: number }, { id: string }>("saveAddress", 30_000, true),
  deleteAddress: call<{ id: string }, { ok: true }>("deleteAddress", 30_000, true),
  webhookLog: call<Record<string, never>, { items: { id: number; awb: string | null; statusId: string | null; matched: boolean; receivedAt: string }[] }>("webhookLog"),
  getWebhookInfo: call<Record<string, never>, { headerName: string; headerValue: string; path: string }>("getWebhookInfo"),
};

/** Where Shadowfax should send status callbacks. */
export const WEBHOOK_URL = `${API_BASE}/api/shadowfax-webhook`;

/** Readable message for any API error. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiCallError) return err.message || err.code;
  return err instanceof Error ? err.message : String(err);
}

/** Field-level problems returned by the server's validation. */
export function errorIssues(err: unknown): { path: string; message: string }[] {
  return err instanceof ApiCallError ? err.issues : [];
}
