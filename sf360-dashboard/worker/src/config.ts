export type SfEnv = "staging" | "production";

/** Base URLs from the Shadowfax docs (developer.shadowfax.in → Forward Logistics → Quickstart → Environments). */
export const BASE_URLS: Record<SfEnv, string> = {
  staging: "https://dale.staging.shadowfax.in/api",
  production: "https://dale.shadowfax.in/api",
};

/** The SFX 360 partner portal, linked from the docs. Used for everything the API cannot do. */
export const PANEL_URL = "https://shadowfax360.in/";

export function parseEnv(v: string | undefined): SfEnv {
  return (v ?? "").trim().toLowerCase() === "production" ? "production" : "staging";
}
