import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { newD1, post } from "./d1shim.ts";
import { onRequestPost as tradeReport } from "../functions/api/trade/report.ts";
import { onRequestPost as swapReport } from "../functions/api/swap/report.ts";
import { sha256, type Account } from "../lib/agentApi.ts";
import { d1Store, type D1 } from "../lib/accountStore.ts";

/* Both report endpoints with a ledger table that refuses the write. The chain and the price feed are fakes. */
const WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", COIN = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const KEY = `nbk_${"a".repeat(32)}`, DIGEST = "5".repeat(88);
const chainTx = {
  blockTime: 1_800_000_000,
  meta: { err: null, preBalances: [2_000_000_000], postBalances: [1_000_000_000], preTokenBalances: [], postTokenBalances: [{ owner: WALLET, mint: COIN, uiTokenAmount: { amount: "5000" } }] },
  transaction: { message: { accountKeys: [{ pubkey: WALLET, signer: true }] } },
};
mock.method(globalThis, "fetch", async (u: unknown) =>
  new Response(JSON.stringify(String(u instanceof Request ? u.url : u).includes("dexscreener") ? { pairs: [] } : { jsonrpc: "2.0", id: 1, result: chainTx }), { headers: { "content-type": "application/json" } }));

/** A database with 1 linked agent. When `broken` is true, only the ledger write fails. */
async function database(broken: boolean): Promise<D1> {
  const db = newD1();
  const acct: Account = { id: "ag1", name: "tester", created: 0, version: 0, active: false, alerts: [], outbox: [], wallet: WALLET };
  assert.ok(await d1Store<Account>(db).create(acct, await sha256(KEY)));
  return { prepare: (q) => { if (broken && /^INSERT INTO real_ledger/.test(q)) throw new Error("D1_ERROR: write failed"); return db.prepare(q); } };
}
const endpoints = [["trade/report", tradeReport], ["swap/report", swapReport]] as const;

for (const [name, handler] of endpoints) {
  const send = async (DB: D1) => { const r = await handler({ request: post(`/api/${name}`, { digest: DIGEST }, { authorization: `Bearer ${KEY}` }), env: { DB } }); return { status: r.status, body: (await r.json()) as Record<string, unknown> }; };

  test(`${name}: a ledger that cannot write gives 500, not "recorded: false"`, async () => {
    assert.deepEqual(await send(await database(true)), { status: 500, body: { error: "report failed" } });
  });
  test(`${name}: the same report 2 times is recorded 1 time`, async () => {
    const db = await database(false), a = await send(db), b = await send(db);
    assert.deepEqual([a.status, a.body.recorded, b.status, b.body.recorded], [200, true, 200, false]);
  });
}
