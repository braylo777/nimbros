import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { approvalText, manifestHash, manifestText, sha256Hex, type Approval, type Manifest } from "./gate.ts";
import { fileInstaller, runFlow } from "./flow.ts";
import { macSandbox } from "./sandbox.ts";
import { memoryLedger } from "../lib/realLedger.ts";

/* These tests run small shell scripts. They touch only new folders below the system temp folder and 1 server on 127.0.0.1. */

const mac = { skip: process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") ? false : "needs macOS with /usr/bin/sandbox-exec; the macos job in ci.yml runs it" };
const script = (body: string) => Buffer.from(`#!/bin/sh\n${body}\n`);
const folder = async () => realpath(await mkdtemp(`${tmpdir()}/sandbox-test-`));
const NOW = 1_800_000_000_000;
const keys = () => {
  const k = generateKeyPairSync("ed25519");
  return { priv: k.privateKey, pub: k.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex") };
};
const sgn = (t: string, k: KeyObject) => sign(null, Buffer.from(t), k).toString("hex");

/** 1 honest purchase of `body` with the real sandbox and the real file installer. */
async function buy(body: string, touches: string[], into: string) {
  const seller = keys(),
    owner = keys(),
    bytes = script(body);
  const manifest: Manifest = { name: "tool", version: "1.0.0", sha256: sha256Hex(bytes), touches, priceCents: 500, seller: seller.pub };
  const approval: Approval = { manifestHash: manifestHash(manifest), priceCents: 500, seller: seller.pub, buyer: "agent-1", expiry: NOW + 1, nonce: "n1", ledgerId: "l1" };
  return runFlow({
    listing: { manifest, manifestSig: sgn(manifestText(manifest), seller.priv), text: "" },
    quoteCents: 500,
    bytes,
    recordedTouches: null,
    sandbox: macSandbox(),
    approval,
    approvalSig: sgn(approvalText(approval), owner.priv),
    ownerKey: owner.pub,
    buyer: "agent-1",
    now: NOW,
    dailyUsd: 75,
    ledger: memoryLedger(),
    ledgerId: "l1",
    install: fileInstaller(into),
  });
}

/** A server on 127.0.0.1 that counts connections. */
async function counter() {
  let hits = 0;
  const server = createServer((s) => {
    hits++;
    s.on("error", () => s.destroy()).resume();
    s.end("HTTP/1.0 200 OK\r\n\r\nok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/`, hits: () => hits, close: () => new Promise((r) => server.close(r)) };
}

test("sandbox: a missing sandbox-exec is refused and the tool does not run", async () => {
  const out = await folder();
  assert.deepEqual(await macSandbox(`${out}/no-such-file`)(script(`echo x > '${out}/a'`), []), { ok: false, code: "NO_SANDBOX" });
  assert.deepEqual(await readdir(out), []);
});

test("sandbox: a clean tool passes, sees an empty environment and leaves no scratch folder", mac, async () => {
  const before = (await readdir(tmpdir())).filter((x) => x.startsWith("nimbros-"));
  const r = await macSandbox()(script('test -z "$HOME$USER$SSH_AUTH_SOCK" || exit 1\necho hi > here && cat here'), []);
  assert.deepEqual(r, { ok: true, touches: [] });
  assert.deepEqual((await readdir(tmpdir())).filter((x) => x.startsWith("nimbros-")), before);
});

test("sandbox: an undeclared write makes 0 files; the same write passes when it is declared", mac, async () => {
  const out = await folder(),
    body = `echo x > '${out}/a'`;
  assert.deepEqual(await macSandbox()(script(body), []), { ok: false, code: "TOUCH_NOT_DECLARED" });
  assert.deepEqual(await macSandbox()(script(body), ["disk", `read:${out}`]), { ok: false, code: "TOUCH_NOT_DECLARED" }); // "disk" opens nothing
  assert.deepEqual(await macSandbox()(script(`ln -s '${out}' l\necho x > l/a`), []), { ok: false, code: "TOUCH_NOT_DECLARED" });
  assert.deepEqual(await readdir(out), []);
  assert.deepEqual(await macSandbox()(script(body), [`write:${out}`]), { ok: true, touches: [`write:${out}`] });
  assert.equal(await readFile(`${out}/a`, "utf8"), "x\n");
});

test("sandbox: a touch text that tries to add rules to the profile opens nothing", mac, async () => {
  const out = await folder();
  const evil = [`write:/x")) (allow default) (allow file-read* (subpath "/`, `write:x`, `network") (allow default`, `(allow default)`];
  assert.equal((await macSandbox()(script(`echo x > '${out}/a'`), evil)).ok, false);
  assert.deepEqual(await readdir(out), []);
});

test("sandbox: an undeclared local connection reaches the server 0 times; a declared one reaches it", mac, async () => {
  const s = await counter(),
    body = `/usr/bin/curl -s -m 5 ${s.url} > /dev/null`;
  try {
    assert.equal((await macSandbox()(script(body), [])).ok, false);
    assert.equal(s.hits(), 0);
    assert.deepEqual(await macSandbox()(script(body), ["network"]), { ok: true, touches: ["network"] });
    assert.equal(s.hits(), 1);
  } finally {
    await s.close();
  }
});

test("sandbox: reads of the home folder, of volumes and of other temp folders are blocked", mac, async () => {
  const out = await folder();
  await writeFile(`${out}/secret`, "s");
  for (const path of [homedir(), `/System/Volumes/Data${homedir()}`, "/Volumes", `${out}/secret`]) {
    const read = path.endsWith("secret") ? "cat" : "ls";
    assert.deepEqual(await macSandbox()(script(`${read} '${path}'`), []), { ok: false, code: "TOUCH_NOT_DECLARED" }, path);
  }
  assert.equal((await macSandbox()(script(`cat '${out}/secret'`), [`read:${out}`])).ok, true);
});

test("sandbox: a tool cannot start a program outside the sandbox", mac, async () => {
  const out = await folder();
  for (const body of [`/bin/launchctl submit -l si.nimbros.test -- /usr/bin/touch '${out}/a'`, `/usr/bin/open '${out}'`, `echo "touch '${out}/a'" | /usr/bin/at now`])
    assert.equal((await macSandbox()(script(body), [])).ok, false, body);
  assert.deepEqual(await readdir(out), []);
});

test("sandbox: a tool that passes the time limit is stopped, with its children", mac, async () => {
  const out = await folder(),
    t0 = Date.now();
  const late = `(sleep 3; echo x > '${out}/a') &\n`; // the write is declared, so only the stop can prevent it
  assert.deepEqual(await macSandbox(undefined, 1000)(script(`${late}sleep 30`), [`write:${out}`]), { ok: false, code: "TOOL_TIMEOUT" });
  assert.ok(Date.now() - t0 < 10_000);
  assert.equal((await macSandbox()(script(`${late}exit 0`), [`write:${out}`])).ok, true);
  await new Promise((r) => setTimeout(r, 4000));
  assert.deepEqual(await readdir(out), []);
});

test("sandbox: a tool that hides its errors is blocked but not reported (known limit)", mac, async () => {
  const out = await folder();
  assert.deepEqual(await macSandbox()(script(`(echo x > '${out}/a') 2>/dev/null\nexit 0`), []), { ok: true, touches: [] });
  assert.deepEqual(await readdir(out), []); // blocked: 0 files
});

test("flow + sandbox: a clean tool installs; an undeclared write stops at the run with 0 files", mac, async () => {
  const top = await folder(),
    tools = `${top}/tools`,
    out = `${top}/out`;
  await mkdir(tools);
  await mkdir(out);
  const bad = await buy(`echo x > '${out}/a'`, ["network"], tools);
  assert.equal(bad.code, "TOUCH_NOT_DECLARED");
  assert.equal(bad.stoppedAt, "run");
  assert.equal(bad.reservedUsd, 5); // the yes was claimed before the run
  assert.deepEqual([await readdir(tools), await readdir(out)], [[], []]);
  const good = await buy("echo scan", [], tools);
  assert.equal(good.code, "ok");
  assert.equal(good.log.length, 6);
  assert.deepEqual(await readdir(tools), ["tool@1.0.0"]);
});

test("sandbox: no process environment is readable: not of the parent, a sibling or the tool itself", mac, async () => {
  const out = await folder(),
    canary = "canary-7f3a-not-a-real-secret";
  const sibling = spawn(process.execPath, ["-e", "setTimeout(() => 0, 60000)"], { // not /bin/sleep: macOS hides the environment of its own programs
     env: { NIMBROS_CANARY: canary } as unknown as NodeJS.ProcessEnv });
  process.env.NIMBROS_CANARY = canary; // for children that copy it
  const parent = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", `const { macSandbox } = await import(${JSON.stringify(import.meta.url.replace("sandbox.test.ts", "sandbox.ts"))}); process.stdin.once("data", async (b) => { console.log(JSON.stringify(await macSandbox()(b, [process.argv[1]]))); process.exit(0); }); console.log("up");`, `write:${out}`], { stdio: ["pipe", "pipe", "inherit"] });
  delete process.env.NIMBROS_CANARY;
  try {
    // KERN_PROCARGS2 (1, 49, pid) holds the arguments and the environment of a process.
    const perl = `for my $p (@ARGV) { my $b = "\\0" x 262144; my $n = pack("Q", 262144); my $m = pack("iii", 1, 49, $p); my $r = syscall(202, $m, 3, $b, $n, 0, 0); print "$p $r ", ($b =~ /NIMBROS_CANARY/ ? "LEAK" : "none"), "\\n"; }`;
    const body = [`/usr/bin/perl -e '${perl}' $PPID ${parent.pid} ${sibling.pid} $$ > '${out}/args' 2>/dev/null`, `/bin/ps -axEww > '${out}/ps' 2>/dev/null`, `/usr/bin/env > '${out}/env'`, `/usr/sbin/sysctl -a > '${out}/sysctl' 2>/dev/null`, "exit 0"].join("\n");
    let said = "";
    await new Promise<void>((end) => {
      parent.stdout.setEncoding("utf8").on("data", (d: string) => {
        if (!said) parent.stdin.write(script(body));
        said += d;
      });
      parent.on("close", () => end());
    });
    assert.match(said, /"ok":true/);
    const args = await readFile(`${out}/args`, "utf8");
    assert.equal(args.trim().split("\n").length, 4, args); // the probe itself ran for 4 processes
    assert.doesNotMatch(args, /LEAK/);
    for (const f of ["ps", "env", "sysctl"]) assert.doesNotMatch(await readFile(`${out}/${f}`, "utf8"), /canary/i, f);
  } finally {
    sibling.kill();
    parent.kill();
  }
});

test("sandbox: \"network\" does not let a tool listen; \"listen\" does", mac, async () => {
  const body = `/usr/bin/perl -MIO::Socket::INET -e 'exit(IO::Socket::INET->new(LocalAddr => "127.0.0.1", LocalPort => 0, Listen => 1) ? 0 : 3)'`;
  assert.equal((await macSandbox()(script(body), [])).ok, false);
  assert.equal((await macSandbox()(script(body), ["network"])).ok, false);
  assert.deepEqual(await macSandbox()(script(body), ["listen"]), { ok: true, touches: ["listen"] });
});

test("sandbox: a child that asks for a new session or group does not live or write after the run", mac, async () => {
  for (const call of ["POSIX::setsid()", "POSIX::setpgid(0, 0)", "syscall(147)"]) {
    const out = await folder();
    const perl = `use POSIX; exit 0 if fork; ${call}; exit 0 if fork; open(F, ">", "${out}/pid"); print F $$; close F; sleep 3; open(F, ">", "${out}/late"); close F; sleep 60;`;
    const r = await macSandbox()(script(`/usr/bin/perl -e '${perl}' 2>/dev/null\nwhile [ ! -s '${out}/pid' ]; do sleep 0.1; done\nexit 0`), [`write:${out}`]);
    assert.equal(r.ok, true, call); // the parent ends well while the child still sleeps
    const pid = Number(await readFile(`${out}/pid`, "utf8"));
    await new Promise((w) => setTimeout(w, 4000));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `${call}: ${pid} is alive`);
    assert.deepEqual(await readdir(out), ["pid"], call);
  }
});

test("sandbox: posix_spawn is closed, because it can start a child in a new session", mac, async () => {
  assert.equal((await macSandbox()(script("echo a | /usr/bin/xargs /bin/echo"), [])).ok, false); // xargs starts its program with posix_spawn
  assert.equal((await macSandbox()(script("echo a | /usr/bin/sort"), [])).ok, true); // the shell uses fork
});
