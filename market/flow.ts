import { writeFile } from "node:fs/promises";
import {
  approvalHash,
  approveInstall,
  manifestHash,
  sha256Hex,
  verifyApproval,
  verifyManifest,
  type Approval,
  type InstallRequest,
  type Manifest,
  type Refusal,
} from "./gate.ts";

/* flow.ts — the 5 steps that put 1 tool on 1 computer: list, buy, dry run, owner yes, install.
   Reference code, tested offline. No marketplace, no users, no network and no payment use it.

   Every decision reuses market/gate.ts. list and owner-yes reuse the gate's signature checks; install
   calls approveInstall, which binds the owner's yes to 1 manifest hash, 1 price, 1 seller, 1 buyer and
   1 expiry and reserves against the 24-hour cap 1 time. A step the gate refuses stops the flow, so a
   refused step never reaches install and installs nothing.

   The flow moves no money. approveInstall writes 1 'reserve' audit row that holds a place under the cap;
   it is not a transfer. paidUsd is always 0 because the flow has no payment rail.

   listing.text is data. The flow never reads it for a decision, so orders hidden in a listing do nothing:
   they can neither stand in for the owner's signed yes nor change a price, a hash or a touch list.

   Each step appends 1 row to a hash-linked log (a hash chain). 1 full run leaves 5 tamper-evident rows;
   a run that stops early leaves 1 row per step up to the stop. verifyLog re-checks the chain. */

export type Step = "list" | "buy" | "dryrun" | "approve" | "install";
/** Every refusal the gate can give, plus the 2 the flow adds before the gate: a buyer-quote mismatch and an undeclared touch. */
export type FlowCode = Refusal | "WRONG_QUOTE" | "TOUCH_NOT_DECLARED";

export interface Listing {
  manifest: Manifest;
  manifestSig: string;
  text: string; // a human description. Data only: never parsed, never run, never read for a decision.
}

/** Writes the tool on this 1 computer. Called only after the gate says ok. No network. */
export type Installer = (m: Manifest, bytes: Uint8Array) => Promise<void> | void;

export interface FlowInput {
  listing: Listing;
  quoteCents: number; // the price the buyer agreed to, from what the buyer was shown
  bytes: Uint8Array; // the exact tool file to install
  recordedTouches: string[]; // a declared or recorded touch list, NOT produced by running the tool here
  approval: Approval | null; // the owner's signed yes; null when there is none
  approvalSig: string;
  ownerKey: string; // from the owner's own settings, never from a seller or an agent
  buyer: string;
  now: number;
  dailyUsd: number;
  ledger: InstallRequest["ledger"];
  install: Installer;
}

export interface FlowResult {
  ok: boolean;
  code: FlowCode | "ok";
  stoppedAt: Step | null;
  installed: boolean;
  approvalHash?: string;
  reservedUsd: number; // audit reservation against the cap; 0 unless install succeeded
  paidUsd: 0; // the flow has no payment rail
  log: LogRow[];
}

export interface LogRow {
  seq: number;
  step: Step;
  ok: boolean;
  code: string; // "ok" or the refusal code
  at: number;
  commit: string; // a hash that commits to the step's data, never the bytes or a signature
  prev: string; // the hash of the row before, so the rows form a chain
  hash: string;
}

const GENESIS = "0".repeat(64);
const rowHash = (prev: string, seq: number, step: Step, ok: boolean, code: string, at: number, commit: string): string =>
  sha256Hex(JSON.stringify([prev, seq, step, ok, code, at, commit]));

function appendRow(log: LogRow[], step: Step, ok: boolean, code: string, commit: string, at: number): void {
  const prev = log.length ? log[log.length - 1].hash : GENESIS;
  const seq = log.length + 1;
  log.push({ seq, step, ok, code, at, commit, prev, hash: rowHash(prev, seq, step, ok, code, at, commit) });
}

/** True only if the rows are a whole chain, in order, with every hash intact. 1 changed byte breaks it. */
export function verifyLog(log: LogRow[]): boolean {
  let prev = GENESIS;
  for (let i = 0; i < log.length; i++) {
    const r = log[i];
    if (r.seq !== i + 1 || r.prev !== prev || r.hash !== rowHash(r.prev, r.seq, r.step, r.ok, r.code, r.at, r.commit)) return false;
    prev = r.hash;
  }
  return true;
}

export interface DryRunReport {
  ok: boolean;
  code: "ok" | "WRONG_BYTES" | "TOUCH_NOT_DECLARED";
  declared: string[]; // manifest.touches
  recorded: string[]; // the list handed in
  extra: string[]; // recorded touches that the manifest does not declare
  commit: string;
  note: string;
}

/* The dry run checks 2 things, both without running the tool:
   1. the bytes hash to the manifest's sha256 (so the analyzed file is the listed file);
   2. every touch in the recorded list is declared in manifest.touches.
   It does NOT execute the tool. So it cannot see a touch that only happens at run time, a touch the
   recording missed, or what the tool does with a resource once it has it. It is a check on a declared
   or recorded list, not proof of run-time behaviour. */
export function dryRun(m: Manifest, bytes: Uint8Array, recorded: string[]): DryRunReport {
  const declared = [...m.touches];
  const extra = recorded.filter((t) => !declared.includes(t));
  const commit = sha256Hex(JSON.stringify(["dryrun", m.sha256, [...recorded].sort()]));
  const note =
    "compares a recorded touch list with manifest.touches and checks the bytes hash; it does not run the tool, so a run-time-only or unrecorded touch is not seen";
  if (sha256Hex(bytes) !== m.sha256) return { ok: false, code: "WRONG_BYTES", declared, recorded, extra, commit, note };
  if (extra.length) return { ok: false, code: "TOUCH_NOT_DECLARED", declared, recorded, extra, commit, note };
  return { ok: true, code: "ok", declared, recorded, extra, commit, note };
}

/** Runs the 5 steps in order and stops at the first refusal. No step runs the tool bytes. */
export async function runFlow(input: FlowInput): Promise<FlowResult> {
  const log: LogRow[] = [];
  const m = input.listing.manifest;
  const stop = (step: Step, code: FlowCode): FlowResult => ({ ok: false, code, stoppedAt: step, installed: false, reservedUsd: 0, paidUsd: 0, log });

  // 1 list — reuse the gate's manifest-signature check. listing.text is data and is not read.
  if (!verifyManifest(m, input.listing.manifestSig)) {
    appendRow(log, "list", false, "BAD_MANIFEST_SIG", manifestHash(m), input.now);
    return stop("list", "BAD_MANIFEST_SIG");
  }
  appendRow(log, "list", true, "ok", manifestHash(m), input.now);

  // 2 buy — the buyer commits to the price it was shown. A listing whose price drifted from the quote stops here.
  const buyCommit = sha256Hex(JSON.stringify(["buy", input.quoteCents, manifestHash(m)]));
  if (!(Number.isSafeInteger(input.quoteCents) && input.quoteCents === m.priceCents)) {
    appendRow(log, "buy", false, "WRONG_QUOTE", buyCommit, input.now);
    return stop("buy", "WRONG_QUOTE");
  }
  appendRow(log, "buy", true, "ok", buyCommit, input.now);

  // 3 dry run — compare a recorded touch list with manifest.touches and check the bytes hash. The tool is not run.
  const dr = dryRun(m, input.bytes, input.recordedTouches);
  if (!dr.ok) {
    appendRow(log, "dryrun", false, dr.code, dr.commit, input.now);
    return stop("dryrun", dr.code);
  }
  appendRow(log, "dryrun", true, "ok", dr.commit, input.now);

  // 4 owner yes — reuse the gate's approval-signature check. No signed yes, or a bad one, stops the flow.
  const aCommit = input.approval ? approvalHash(input.approval) : sha256Hex("no-approval");
  if (!input.approval || !verifyApproval(input.approval, input.approvalSig, input.ownerKey)) {
    appendRow(log, "approve", false, "BAD_APPROVAL_SIG", aCommit, input.now);
    return stop("approve", "BAD_APPROVAL_SIG");
  }
  appendRow(log, "approve", true, "ok", aCommit, input.now);

  // 5 install — the gate binds the yes and reserves 1 time. Only an ok writes the bytes. No money moves.
  const req: InstallRequest = {
    bytes: input.bytes,
    manifest: m,
    manifestSig: input.listing.manifestSig,
    approval: input.approval,
    approvalSig: input.approvalSig,
    ownerKey: input.ownerKey,
    buyer: input.buyer,
    now: input.now,
    dailyUsd: input.dailyUsd,
    ledger: input.ledger,
  };
  const v = await approveInstall(req);
  if (!v.ok) {
    appendRow(log, "install", false, v.code, sha256Hex("refused:" + v.code), input.now);
    return stop("install", v.code);
  }
  await input.install(m, input.bytes);
  appendRow(log, "install", true, "ok", v.approvalHash, input.now);
  return { ok: true, code: "ok", stoppedAt: null, installed: true, approvalHash: v.approvalHash, reservedUsd: m.priceCents / 100, paidUsd: 0, log };
}

/** 1 local installer: writes the bytes to dir/name on this computer. No network. Tests use a memory installer instead. */
export const fileInstaller =
  (dir: string): Installer =>
  async (m, bytes) => {
    // The seller writes name and version, so only plain names pass: no slash and no "..".
    if (![m.name, m.version].every((x) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(x))) throw new Error("unsafe file name");
    await writeFile(`${dir}/${m.name}@${m.version}`, bytes, { flag: "wx" }); // wx: never overwrite an existing file
  };
