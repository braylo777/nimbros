import test from "node:test";
import assert from "node:assert/strict";
import { d1Ledger, memoryLedger, type Ledger, type LedgerRow } from "./realLedger.ts";
import { newD1 } from "../tests/d1shim.ts";
import type { D1 } from "./accountStore.ts";
import { planTrade, type Agent, type Deps } from "./realTrade.ts";
import { SOL_MINT, type RealConfig } from "./realPolicy.ts";

const A = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const COIN = "DeepMint1111111111111111111111111111111111";
const agent: Agent = { id: "ag1", wallet: A };
const cfg = (o: Partial<RealConfig> = {}): RealConfig => ({ enabled: true, killed: false, allow: { [A]: { perTradeUsd: 25, dailyUsd: 75 } }, feeBps: 0, treasuryAddress: "", ...o });

/* SOL = $1, DEEP = $0.02 (so 1 SOL buys 50 DEEP at market) */
function deps(o: Partial<Deps> = {}): Deps & { built: number } {
  const d = {
    cfg: cfg(), ledger: memoryLedger(), now: () => 1_000_000, rand: () => "abcdef0123456789abcdef",
    solUsd: async () => 1,
    market: async () => ({ price: 0.02, liquidityUsd: 100_000 }),
    decimals: async () => 6,
    mint: async () => "good" as const,
    established: () => false,
    quote: async (_f: string, _t: string, amt: bigint) => ({ amountIn: amt, amountOut: (amt / 1000n) * 49n, insufficient: false, router: { spend: amt } }), // 1 SUI (1e9) -> 49 DEEP (49e6): ~2% cost
    built: 0,
    buildAndSimulate: async (r: unknown, address: string) => {
      d.built++;
      const spend = (r as { spend: bigint }).spend;
      return { tx: "{}", bytes: "AAEC", success: true, changes: [{ coinType: SOL_MINT, address, amount: String(-(spend + 2000n)) }, { coinType: COIN, address, amount: String((spend / 1000n) * 49n) }] };
    },
    ...o,
  };
  return d as Deps & { built: number };
}
const buy = (o: object = {}) => ({ side: "buy", coin: COIN, amount: "0.01", address: A, ...o });

test("a good buy returns an unsigned, simulated transaction with the numbers the agent needs", async () => {
  const d = deps();
  const p = await planTrade(d, agent, buy());
  assert.ok(p.ok, JSON.stringify(p));
  if (!p.ok) return;
  assert.equal(p.spend, "10000000");
  assert.equal(p.txBytes, "AAEC");                       // the exact bytes to sign
  assert.equal(p.spendDecimals, 9);
  assert.equal(p.receiveDecimals, 6);
  assert.equal(p.receiveCoin, COIN);
  assert.equal(p.minOutRaw, String((490000n * 99n) / 100n)); // 1% default slippage, floored
  assert.ok(p.usd > 0.0099 && p.usd < 0.0101);
  assert.equal(d.built, 1);
  assert.equal(await d.ledger.spentUsd(A, 0), p.usd); // reserved against the daily cap
  assert.equal(p.feeBps, 0); // no treasury configured in this fixture -> fee collection is off
});

test("the plan reports the platform fee rate straight from config, for the CLI to show before signing", async () => {
  const d = deps({ cfg: cfg({ feeBps: 50, treasuryAddress: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1" }) });
  const p = await planTrade(d, agent, buy());
  assert.ok(p.ok, JSON.stringify(p));
  if (p.ok) assert.equal(p.feeBps, 50);
});

test("cheap gates fire before any network work: off, killed, not allowed, not linked", async () => {
  const c = async (cfgO: Partial<RealConfig>, ag = agent, r = buy()) => { const d = deps({ cfg: cfg(cfgO) }); const p = await planTrade(d, ag, r); assert.equal(d.built, 0); return p.ok ? "ok" : `${p.status}:${p.code}`; };
  assert.equal(await c({ enabled: false }), "503:OFF");
  assert.equal(await c({ killed: true }), "503:KILLED");
  assert.equal(await c({ allow: {} }), "403:NOT_ALLOWED");
  assert.equal(await c({}, { ...agent, wallet: undefined }), "403:NOT_LINKED");
});

test("caps use the dollar size, and the daily cap counts what earlier builds already reserved", async () => {
  const d = deps();
  const big = await planTrade(d, agent, buy({ amount: "26" })); // 26 SUI = $26 > $25
  assert.ok(!big.ok && big.code === "OVER_TRADE_CAP");
  for (let i = 0; i < 3; i++) { d.rand = () => `id${i}`.padEnd(12, "0"); assert.ok((await planTrade(d, agent, buy({ amount: "25" }))).ok); }
  const over = await planTrade(d, agent, buy({ amount: "1" }));
  assert.ok(!over.ok && over.code === "OVER_DAILY_CAP"); // $75 already reserved
  d.now = () => 1_000_000 + 86_400_001; // a day later the window has moved on
  d.rand = () => "id3".padEnd(12, "0"); // each reservation needs its own id
  assert.ok((await planTrade(d, agent, buy({ amount: "1" }))).ok);
});

test("input validation", async () => {
  const c = async (r: object) => { const p = await planTrade(deps(), agent, r); return p.ok ? "ok" : p.code; };
  assert.equal(await c({ side: "hold", coin: COIN, amount: "1", address: A }), "BAD_REQUEST");
  assert.equal(await c(buy({ coin: "nope" })), "BAD_REQUEST");
  assert.equal(await c(buy({ address: "abc" })), "BAD_REQUEST");
  assert.equal(await c(buy({ amount: "-1" })), "BAD_AMOUNT");
  assert.equal(await c(buy({ amount: "0.0000000001" })), "BAD_AMOUNT"); // more than 9 decimals of SOL
  assert.equal(await c(buy({ coin: SOL_MINT })), "BAD_COIN");
});

test("refuses on no price, no route, thin pool, high impact, unlocked mint, or a bad simulation", async () => {
  const c = async (o: Partial<Deps>, r = buy()) => { const d = deps(o); const p = await planTrade(d, agent, r); return p.ok ? "ok" : p.code; };
  assert.equal(await c({ market: async () => null }), "NO_PRICE");
  assert.equal(await c({ solUsd: async () => null }), "NO_PRICE");
  assert.equal(await c({ quote: async () => null }), "NO_ROUTE");
  assert.equal(await c({ quote: async (_f, _t, a) => ({ amountIn: a, amountOut: 1n, insufficient: true, router: {} }) }), "NO_ROUTE");
  assert.equal(await c({ market: async () => ({ price: 0.02, liquidityUsd: 5_000 }) }), "THIN_POOL");
  assert.equal(await c({ quote: async (_f, _t, a) => ({ amountIn: a, amountOut: (a / 1000n) * 30n, insufficient: false, router: {} }) }), "HIGH_IMPACT"); // 40% worse than market
  assert.equal(await c({ mint: async () => "warn" }), "MINT_NOT_LOCKED");
  assert.equal(await c({ buildAndSimulate: async (_r, address) => ({ tx: "{}", bytes: "AAEC", success: true, changes: [{ coinType: SOL_MINT, address, amount: "-90000000" }, { coinType: COIN, address, amount: "490000" }] }) }), "OVERSPEND");
  assert.equal(await c({ buildAndSimulate: async () => ({ tx: "{}", bytes: "", success: false, changes: undefined }) }), "SIM_FAILED");
});

test("nothing is reserved when a plan is refused", async () => {
  const d = deps({ mint: async () => "warn" });
  await planTrade(d, agent, buy());
  assert.equal(await d.ledger.spentUsd(A, 0), 0);
});

test("a sell is sized in the coin, skips the mint and liquidity gate, and still simulates", async () => {
  const d = deps({
    quote: async (_f, _t, a) => ({ amountIn: a, amountOut: (a * 20n * 98n) / 100n, insufficient: false, router: {} }), // 1 DEEP (1e6) -> 0.0196 SUI
    mint: async () => { throw new Error("mint check must not run for sells"); },
    market: async () => ({ price: 0.02, liquidityUsd: 100 }),
    buildAndSimulate: async (_r, address) => ({ tx: "{}", bytes: "AAEC", success: true, changes: [{ coinType: COIN, address, amount: "-1000000" }, { coinType: SOL_MINT, address, amount: "19600000" }] }),
  });
  const p = await planTrade(d, agent, { side: "sell", coin: COIN, amount: "1", address: A });
  assert.ok(p.ok, JSON.stringify(p));
});

test("an established coin skips the mint-lock test (but still faces the liquidity and impact gates); a build that throws is a clean refusal", async () => {
  const warn = deps({ mint: async () => "warn", established: () => true });
  assert.ok((await planTrade(warn, agent, buy())).ok);
  const thin = deps({ established: () => true, market: async () => ({ price: 0.02, liquidityUsd: 5_000 }) });
  const p = await planTrade(thin, agent, buy());
  assert.ok(!p.ok && p.code === "THIN_POOL");
  const boom = deps({ buildAndSimulate: async () => { throw new Error("Insufficient balance of A for owner B"); } });
  const q = await planTrade(boom, agent, buy());
  assert.ok(!q.ok && q.code === "BUILD_FAILED" && q.status === 422 && /doesn't hold enough/.test(q.message));
  assert.equal(await boom.ledger.spentUsd(A, 0), 0); // nothing reserved
});

/* ---- the daily cap is held by one atomic reservation, not by a read followed by a write ---- */
const ids = () => { let n = 0; return () => `res${n++}`.padEnd(12, "0"); };
const ledgers: [string, () => Ledger][] = [["memory", memoryLedger], ["SQLite", () => d1Ledger(newD1())]];
const row = (id: string, usd: number, o: Partial<LedgerRow> = {}): LedgerRow => ({ id, ts: 1_000, agentId: "ag1", address: A, kind: "reserve", usd, detail: {}, ...o });

for (const [name, make] of ledgers) {
  test(`10 parallel $20 builds under a $75 daily cap give exactly 3 approvals (${name})`, async () => {
    const d = deps({ ledger: make(), rand: ids() });
    const plans = await Promise.all(Array.from({ length: 10 }, () => planTrade(d, agent, buy({ amount: "20" }))));
    assert.equal(d.built, 10); // every build passed the early read, so only the reservation can hold the cap
    assert.equal(plans.filter((p) => p.ok).length, 3);
    for (const p of plans) if (!p.ok) {
      assert.deepEqual([p.status, p.code, p.message], [403, "OVER_DAILY_CAP", "Over the $75 24-hour cap ($60.00 used)."]);
      assert.ok(!("txBytes" in p) && !("tx" in p)); // a refusal carries no transaction
    }
    assert.equal(await d.ledger.spentUsd(A, 0), 60);
  });

  test(`reserve: exactly the cap fits, one cent more does not, and only this wallet's recent reserve rows count (${name})`, async () => {
    const l = make();
    assert.equal(await l.reserve(row("a", 50), 0, 75), true);
    assert.equal(await l.reserve(row("b", 25.01), 0, 75), false);
    assert.equal(await l.reserve(row("c", 25), 0, 75), true); // 50 + 25 = 75, exactly the cap
    assert.equal(await l.reserve(row("d", 0.01), 0, 75), false);
    assert.equal(await l.spentUsd(A, 0), 75);
    assert.equal(await l.reserve(row("e", 75, { address: "other" }), 0, 75), true); // another wallet has its own cap
    assert.equal(await l.reserve(row("f", 75, { ts: 2_000 }), 1_001, 75), true); // the older rows left the window
    assert.equal(await l.add(row("g", 500, { address: "third", kind: "reported" })), true);
    assert.equal(await l.reserve(row("h", 75, { address: "third" }), 0, 75), true); // reported rows are not reservations
    assert.equal(await l.reserve(row("i", 76, { address: "fourth" }), 0, 75), false); // over the cap on its own
  });
}

test("reserve writes the full audit row, and a repeated id is refused by the database", async () => {
  const l = d1Ledger(newD1());
  const r = row("a", 20, { detail: { side: "buy" } });
  assert.equal(await l.reserve(r, 0, 75), true);
  assert.deepEqual((await l.history(A, 5)).map((x) => ({ ...x })), [{ ...r, digest: undefined }]);
  assert.equal(await l.reserve(r, 0, 75), false);
  assert.equal(await l.spentUsd(A, 0), 20);
});

test("a ledger that cannot write approves nothing: 10 builds, 0 approvals", async () => {
  const good = newD1();
  // reads work, every write throws: the case where the old code still handed out the transaction
  const readOnly: D1 = { prepare: (q) => { if (/^\s*INSERT/i.test(q)) throw new Error("D1_ERROR: write failed"); return good.prepare(q); } };
  const d = deps({ ledger: d1Ledger(readOnly), rand: ids() });
  const plans = await Promise.all(Array.from({ length: 10 }, () => planTrade(d, agent, buy({ amount: "20" }))));
  assert.equal(plans.filter((p) => p.ok).length, 0);
  for (const p of plans) assert.ok(!p.ok && p.status === 403 && p.code === "OVER_DAILY_CAP" && !("txBytes" in p));

  // the whole database is down: the early read throws, so there is no plan at all
  const down: D1 = { prepare: () => { throw new Error("D1_ERROR: down"); } };
  const dead = await Promise.allSettled(Array.from({ length: 10 }, () => planTrade(deps({ ledger: d1Ledger(down) }), agent, buy({ amount: "20" }))));
  assert.equal(dead.filter((x) => x.status === "fulfilled" && x.value.ok).length, 0);
});

test("the kill switch is part of the reserve write: row absent = 1 row, row present = 0 rows", async () => {
  const db = newD1(), l = d1Ledger(db);
  assert.equal(await l.reserve(row("a", 20), 0, 75), true);
  assert.equal((await l.history(A, 5)).length, 1);
  await db.prepare("INSERT INTO blobs (k, v) VALUES ('killswitch', '1')").run();
  assert.equal(await l.reserve(row("b", 20), 0, 75), false);
  assert.equal((await l.history(A, 5)).length, 1);
  await db.prepare("DELETE FROM blobs WHERE k = 'killswitch'").run();
  assert.equal(await l.reserve(row("b", 20), 0, 75), true);
});

test("a ledger that cannot be read gives 503 LEDGER_UNAVAILABLE, not a cap refusal", async () => {
  const want = [503, "LEDGER_UNAVAILABLE", "The trade ledger is down. No trade was built."];
  const down: D1 = { prepare: () => { throw new Error("D1_ERROR: down"); } };
  const early = await planTrade(deps({ ledger: d1Ledger(down) }), agent, buy());
  assert.ok(!early.ok);
  assert.deepEqual([early.status, early.code, early.message], want);

  // the first read works, then the database stops: the reserve write and the read after it both fail
  const good = newD1();
  let reads = 0;
  const dies: D1 = { prepare: (q) => { if (/^\s*INSERT/i.test(q) || reads++ > 0) throw new Error("D1_ERROR: down"); return good.prepare(q); } };
  const d = deps({ ledger: d1Ledger(dies) });
  const late = await planTrade(d, agent, buy());
  assert.equal(d.built, 1);
  assert.ok(!late.ok);
  assert.deepEqual([late.status, late.code, late.message], want);
});

for (const [name, make] of ledgers) {
  test(`add: a repeated digest is false, a repeated id with a new digest throws (${name})`, async () => {
    const l = make(), r = (id: string, digest: string) => row(id, 0, { kind: "reported", digest });
    assert.equal(await l.add(r("rep1", "D1")), true);
    assert.equal(await l.add(r("rep1", "D1")), false); // the same report again
    assert.equal(await l.add(r("hum1", "D1")), false); // the same trade, reported by a person
    await assert.rejects(() => l.add(r("rep1", "D2")), /repeated id|real_ledger\.id/);
    assert.equal((await l.history(A, 9)).length, 1);
  });
  test(`reserve refuses a repeated id when the cap still has space (${name})`, async () => {
    const l = make();
    assert.equal(await l.reserve(row("a", 1), 0, 75), true);
    assert.equal(await l.reserve(row("a", 1), 0, 75), false);
    assert.equal(await l.spentUsd(A, 0), 1);
  });
}
