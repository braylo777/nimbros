import { createHash, createPublicKey, verify } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Ledger } from "../lib/realLedger.ts";

/* Reference code for 1 marketplace gate: may this agent install these bytes at this price? Tested offline. No marketplace uses it.
   The seller signs a manifest. The owner signs an approval of 1 manifest, 1 price, 1 seller, 1 buyer, 1 ledger and 1 expiry time.
   The hash of the approval is the row id in the ledger, so the PRIMARY KEY lets each approval pass 1 time only, and the ledger id in the signed text stops a second use on a second ledger.
   The gate trusts the ledger id it gets: 2 ledgers with 1 id accept 1 approval 2 times.
   The same write holds the 24-hour cap and reads the kill switch (reserve in lib/realLedger.ts).
   Not in this gate: the allowlist, the per-trade cap, the tool check and the payment.

   Prices are whole US cents in the signed text. They become dollars only for the ledger, which stores USD.
   Keys, hashes and signatures are lowercase hex. Times are milliseconds since 1970. */

export interface Manifest { name: string; version: string; sha256: string; touches: string[]; priceCents: number; seller: string } // seller = ed25519 public key
export interface Approval { manifestHash: string; priceCents: number; seller: string; buyer: string; expiry: number; nonce: string; ledgerId: string } // a new nonce makes a second, equal purchase a different approval
export interface InstallRequest {
  bytes: Uint8Array;      // the exact tool file to install
  manifest: Manifest; manifestSig: string;
  approval: Approval; approvalSig: string;
  ownerKey: string;       // from the owner's own settings, never from the request of a seller or an agent
  buyer: string;          // the agent that asks; its 24-hour cap counts
  now: number;
  dailyUsd: number;
  ledger: Pick<Ledger, "reserve">;
  ledgerId: string;       // the owner's name for this ledger, from the owner's own settings; a different ledger needs a different name
}
export type Refusal = "BAD_INPUT" | "BAD_NAME" | "BAD_MANIFEST_SIG" | "BAD_APPROVAL_SIG" | "WRONG_BYTES" | "WRONG_MANIFEST" | "WRONG_PRICE" | "WRONG_SELLER" | "WRONG_BUYER" | "WRONG_LEDGER" | "EXPIRED" | "NOT_RESERVED";
export type Verdict = { ok: true; approvalHash: string } | { ok: false; code: Refusal };

const DAY_MS = 86_400_000;
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex"); // the DER header that comes before a raw 32-byte ed25519 public key
const hex = (v: unknown, bytes: number): v is string => typeof v === "string" && v.length === bytes * 2 && /^[0-9a-f]+$/.test(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0; // a negative price would give cap space back

/** The seller writes name and version. Only plain file names pass: no slash, no "..", no control character. */
export const plainName = (m: Manifest): boolean => [m.name, m.version].every((x) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(x));
export const manifestOk = (m: Manifest): boolean => !!m && text(m.name) && text(m.version) && hex(m.sha256, 32) && Array.isArray(m.touches) && m.touches.every(text) && whole(m.priceCents) && hex(m.seller, 32);
export const approvalOk = (a: Approval): boolean => !!a && hex(a.manifestHash, 32) && whole(a.priceCents) && hex(a.seller, 32) && text(a.buyer) && whole(a.expiry) && text(a.nonce) && text(a.ledgerId);

export const sha256Hex = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");

/* The signed text is a JSON array in a fixed order. Its first item names the type, so a signature on one type is never valid for the other. */
export const manifestText = (m: Manifest): string => JSON.stringify(["nimbros-manifest-v1", m.name, m.version, m.sha256, m.touches, m.priceCents, m.seller]);
export const approvalText = (a: Approval): string => JSON.stringify(["nimbros-approval-v2", a.manifestHash, a.priceCents, a.seller, a.buyer, a.expiry, a.nonce, a.ledgerId]);
export const manifestHash = (m: Manifest): string => sha256Hex(manifestText(m));
/** The hash is over the signed text, not the signature: a second signature on the same approval gives no second use. */
export const approvalHash = (a: Approval): string => sha256Hex(approvalText(a));

/** True only for a signature by a sound key. A small-order key accepts signatures that nobody made, so only a point of the prime-order group passes. */
export function signed(message: string, sig: string, key: string): boolean {
  if (!hex(sig, 64) || !hex(key, 32)) return false;
  try {
    const point = ed25519.Point.fromHex(key);
    if (point.isSmallOrder() || !point.isTorsionFree()) return false;
    const pub = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(key, "hex")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(message), pub, Buffer.from(sig, "hex"));
  } catch { return false; } // not a usable key: nothing is proved
}
export const verifyManifest = (m: Manifest, sig: string): boolean => manifestOk(m) && signed(manifestText(m), sig, m.seller);
export const verifyApproval = (a: Approval, sig: string, ownerKey: string): boolean => approvalOk(a) && signed(approvalText(a), sig, ownerKey);

/** Every check runs before the ledger write, so a refused request does not use up the approval. */
export async function approveInstall(r: InstallRequest): Promise<Verdict> {
  const { manifest: m, approval: a } = r;
  const no = (code: Refusal): Verdict => ({ ok: false, code });
  if (!manifestOk(m) || !approvalOk(a)) return no("BAD_INPUT");
  if (!plainName(m)) return no("BAD_NAME");
  if (!verifyManifest(m, r.manifestSig)) return no("BAD_MANIFEST_SIG");
  if (!verifyApproval(a, r.approvalSig, r.ownerKey)) return no("BAD_APPROVAL_SIG");
  if (sha256Hex(r.bytes) !== m.sha256) return no("WRONG_BYTES");
  if (a.priceCents !== m.priceCents) return no("WRONG_PRICE");
  if (a.seller !== m.seller) return no("WRONG_SELLER");
  if (a.manifestHash !== manifestHash(m)) return no("WRONG_MANIFEST"); // another version, name or touch list
  if (a.buyer !== r.buyer) return no("WRONG_BUYER");
  if (a.ledgerId !== r.ledgerId) return no("WRONG_LEDGER"); // the row id of this approval is not in this ledger, so only the signed ledger id can stop a second use here
  if (!(r.now < a.expiry)) return no("EXPIRED");

  const id = approvalHash(a);
  const detail = { name: m.name, version: m.version, sha256: m.sha256, seller: m.seller, manifestHash: a.manifestHash };
  // the 1e-9 is the float tolerance that planTrade uses for the same cap
  const reserved = await r.ledger.reserve({ id, ts: r.now, agentId: a.buyer, address: a.buyer, kind: "reserve", usd: a.priceCents / 100, detail }, r.now - DAY_MS, r.dailyUsd + 1e-9);
  return reserved ? { ok: true, approvalHash: id } : no("NOT_RESERVED"); // used before, over the cap, kill switch on, or no ledger
}
