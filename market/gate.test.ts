import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { approvalHash, approvalText, approveInstall, manifestHash, manifestText, sha256Hex, verifyApproval, verifyManifest, type Approval, type InstallRequest, type Manifest, type Verdict } from "./gate.ts";
import { d1Ledger, memoryLedger, type Ledger } from "../lib/realLedger.ts";
import { newD1 } from "../tests/d1shim.ts";

const NOW = 1_800_000_000_000, BUYER = "agent-1";
const keys = () => { const k = generateKeyPairSync("ed25519"); return { priv: k.privateKey, pub: k.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex") }; };
const seller = keys(), owner = keys(), stranger = keys();
const sig = (text: string, k: KeyObject) => sign(null, Buffer.from(text), k).toString("hex");
const tool = Buffer.from("#!/bin/sh\necho scan\n");

/** An honest request for a $5 tool. `m` and `a` change a field BEFORE it is signed. */
function request(ledger: Pick<Ledger, "reserve">, o: { m?: Partial<Manifest>; a?: Partial<Approval>; r?: Partial<InstallRequest> } = {}): InstallRequest {
  const manifest: Manifest = { name: "port-scan", version: "1.0.0", sha256: sha256Hex(tool), touches: ["network"], priceCents: 500, seller: seller.pub, ...o.m };
  const approval: Approval = { manifestHash: manifestHash(manifest), priceCents: manifest.priceCents, seller: manifest.seller, buyer: BUYER, expiry: NOW + 60_000, nonce: "n1", ...o.a };
  return { bytes: tool, manifest, manifestSig: sig(manifestText(manifest), seller.priv), approval, approvalSig: sig(approvalText(approval), owner.priv), ownerKey: owner.pub, buyer: BUYER, now: NOW, dailyUsd: 75, ledger, ...o.r };
}
const listing = (r: InstallRequest) => ({ manifest: r.manifest, manifestSig: r.manifestSig });
const code = (v: Verdict) => (v.ok ? "ok" : v.code);
const passes = (vs: Verdict[]) => vs.filter((v) => v.ok).length;
const ledgers: [string, () => Ledger][] = [["memory", memoryLedger], ["SQLite", () => d1Ledger(newD1())]];

for (const [name, make] of ledgers) {
  test(`gate: 100 parallel uses of 1 approval give exactly 1 pass (${name})`, async () => {
    const l = make(), r = request(l, { r: { dailyUsd: 1_000_000 } }); // the cap has space for all 100, so only the row id can stop them
    const vs = await Promise.all(Array.from({ length: 100 }, () => approveInstall(r)));
    assert.equal(passes(vs), 1);
    assert.ok(vs.every((v) => v.ok || v.code === "NOT_RESERVED"));
    assert.equal(await l.spentUsd(BUYER, 0), 5);
  });

  test(`gate: 20 different $5 approvals under a $75 cap give exactly 15 passes (${name})`, async () => {
    const l = make();
    const vs = await Promise.all(Array.from({ length: 20 }, (_, i) => approveInstall(request(l, { a: { nonce: `n${i}` } }))));
    assert.equal(passes(vs), 15);
    assert.equal(await l.spentUsd(BUYER, 0), 75);
  });
}

test("gate: changed bytes, price, version, key, an old approval and a price over the cap are each refused, and none uses up the approval", async () => {
  const l = d1Ledger(newD1()), good = request(l);
  const cases: [string, InstallRequest, string][] = [
    ["bytes", { ...good, bytes: Buffer.from("#!/bin/sh\necho steal\n") }, "WRONG_BYTES"],
    ["price", { ...good, ...listing(request(l, { m: { priceCents: 900 } })) }, "WRONG_PRICE"], // the seller signs a new price; the owner approved $5
    ["version", { ...good, ...listing(request(l, { m: { version: "1.0.1" } })) }, "WRONG_MANIFEST"],
    ["key", { ...good, approvalSig: sig(approvalText(good.approval), stranger.priv) }, "BAD_APPROVAL_SIG"],
    ["expired", { ...good, now: good.approval.expiry }, "EXPIRED"],
    ["over cap", request(l, { m: { priceCents: 7501 } }), "NOT_RESERVED"],
  ];
  for (const [what, r, want] of cases) assert.equal(code(await approveInstall(r)), want, what);
  assert.equal(await l.spentUsd(BUYER, 0), 0);
  assert.equal(code(await approveInstall(good)), "ok");
});

test("gate: a field that changes after the signature breaks the signature", async () => {
  const l = memoryLedger(), g = request(l);
  assert.equal(code(await approveInstall({ ...g, manifest: { ...g.manifest, touches: [] } })), "BAD_MANIFEST_SIG");
  assert.equal(code(await approveInstall({ ...g, manifestSig: sig(manifestText(g.manifest), stranger.priv) })), "BAD_MANIFEST_SIG");
  for (const change of [{ priceCents: 1 }, { nonce: "n2" }, { expiry: NOW + 9e9 }, { buyer: "agent-2" }])
    assert.equal(code(await approveInstall({ ...g, approval: { ...g.approval, ...change } })), "BAD_APPROVAL_SIG");
});

test("gate: another seller, another buyer and values with a wrong shape are refused", async () => {
  const l = memoryLedger(), g = request(l);
  const copy: Manifest = { ...g.manifest, seller: stranger.pub }; // the same tool, listed by a different seller
  assert.equal(code(await approveInstall({ ...g, manifest: copy, manifestSig: sig(manifestText(copy), stranger.priv) })), "WRONG_SELLER");
  assert.equal(code(await approveInstall({ ...g, buyer: "agent-2" })), "WRONG_BUYER");
  for (const priceCents of [-500, 4.5, NaN, Infinity]) assert.equal(code(await approveInstall(request(l, { m: { priceCents } }))), "BAD_INPUT");
  assert.equal(code(await approveInstall({ ...g, ownerKey: "" })), "BAD_APPROVAL_SIG");
  assert.equal(code(await approveInstall({ ...g, now: NaN })), "EXPIRED");
  assert.equal(code(await approveInstall({ ...g, dailyUsd: NaN })), "NOT_RESERVED");
  assert.equal(await l.spentUsd(BUYER, 0), 0);
});

test("gate: 2 equal purchases need 2 nonces, and the 2 signed types have different first items", async () => {
  const l = d1Ledger(newD1()), one = request(l), two = request(l, { a: { nonce: "n2" } });
  assert.notEqual(approvalHash(one.approval), approvalHash(two.approval));
  assert.deepEqual([code(await approveInstall(one)), code(await approveInstall(two)), code(await approveInstall(one))], ["ok", "ok", "NOT_RESERVED"]);
  assert.ok(verifyManifest(one.manifest, one.manifestSig) && verifyApproval(one.approval, one.approvalSig, owner.pub));
  assert.notEqual(JSON.parse(manifestText(one.manifest))[0], JSON.parse(approvalText(one.approval))[0]);
});

test("gate: the kill switch and a broken ledger stop an honest install", async () => {
  const db = newD1();
  await db.prepare("INSERT INTO blobs (k, v) VALUES ('killswitch', '1')").run();
  assert.equal(code(await approveInstall(request(d1Ledger(db)))), "NOT_RESERVED");
  assert.equal(code(await approveInstall(request(d1Ledger({ prepare: () => { throw new Error("D1_ERROR: down"); } })))), "NOT_RESERVED");
});
