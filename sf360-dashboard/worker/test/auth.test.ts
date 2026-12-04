import { describe, expect, it } from "vitest";
import { assertOwner, parseAllowedEmails, verifyIdToken } from "../src/auth";

const PROJECT = "demo-proj";
const b64url = (data: Uint8Array | string) =>
  Buffer.from(typeof data === "string" ? data : data).toString("base64url");

let signerCount = 0;
async function makeSigner() {
  const kid = `k${++signerCount}`;
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] }), {
      headers: { "cache-control": "max-age=600" },
    })) as unknown as typeof fetch;
  const sign = async (claims: Record<string, unknown>) => {
    const h = b64url(JSON.stringify({ alg: "RS256", kid }));
    const p = b64url(JSON.stringify(claims));
    const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${h}.${p}`)));
    return `${h}.${p}.${b64url(sig)}`;
  };
  return { fetchImpl, sign };
}

const now = Math.floor(Date.now() / 1000);
const good = {
  sub: "u1",
  aud: PROJECT,
  iss: `https://securetoken.google.com/${PROJECT}`,
  iat: now - 10,
  exp: now + 3000,
  email: "Owner@Example.com",
  email_verified: true,
};

describe("Firebase ID token verification", () => {
  it("accepts a correctly signed token and checks the allow-list", async () => {
    const { fetchImpl, sign } = await makeSigner();
    const claims = await verifyIdToken(await sign(good), PROJECT, { fetchImpl });
    expect(assertOwner(claims, parseAllowedEmails("owner@example.com"))).toBe("owner@example.com");
    expect(() => assertOwner(claims, parseAllowedEmails("someone@else.com"))).toThrow(/not allowed/);
    expect(() => assertOwner({ ...claims, email_verified: false }, parseAllowedEmails("owner@example.com"))).toThrow(/verify/);
  });

  it("rejects wrong project, expired and tampered tokens", async () => {
    const { fetchImpl, sign } = await makeSigner();
    await expect(verifyIdToken(await sign({ ...good, aud: "other" }), PROJECT, { fetchImpl })).rejects.toThrow();
    await expect(verifyIdToken(await sign({ ...good, exp: now - 1 }), PROJECT, { fetchImpl })).rejects.toThrow(/expired/);
    const t = await sign(good);
    const [h, , sig] = t.split(".");
    const forged = `${h}.${b64url(JSON.stringify({ ...good, email: "attacker@x.com" }))}.${sig}`;
    await expect(verifyIdToken(forged, PROJECT, { fetchImpl })).rejects.toThrow();
  });

  it("accepts unsigned emulator tokens only when explicitly allowed", async () => {
    const unsigned = `${b64url(JSON.stringify({ alg: "none" }))}.${b64url(JSON.stringify(good))}.`;
    await expect(verifyIdToken(unsigned, PROJECT, { fetchImpl: (async () => new Response("{}")) as never })).rejects.toThrow();
    await expect(verifyIdToken(unsigned, PROJECT, { allowUnsignedEmulatorTokens: true })).resolves.toMatchObject({ sub: "u1" });
  });
});
