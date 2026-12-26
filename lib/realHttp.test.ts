import test from "node:test";
import assert from "node:assert/strict";
import { realConfig, type RealEnv } from "./realHttp.ts";
import { newD1 } from "../tests/d1shim.ts";

const killed = async (env: RealEnv) => (await realConfig(env)).killed;

test("kill switch: no database = killed", async () => {
  assert.equal(await killed({ REAL_AGENT_TRADING: "1" }), true);
});

test("kill switch: the D1 row stops trading, and trading starts again when the row is gone", async () => {
  const DB = newD1();
  assert.equal(await killed({ DB }), false);
  await DB.prepare("INSERT INTO blobs (k, v) VALUES ('killswitch', '1')").run();
  assert.equal(await killed({ DB }), true);
  await DB.prepare("DELETE FROM blobs WHERE k = 'killswitch'").run();
  assert.equal(await killed({ DB }), false);
});

test("kill switch: a read error = killed", async () => {
  assert.equal(await killed({ DB: { prepare: () => { throw new Error("D1_ERROR: down"); } } }), true);
});
