import { writeFile } from "node:fs/promises";
import {
  approvalHash,
  approvalOk,
  approveInstall,
  manifestHash,
  manifestOk,
  plainName,
  sha256Hex,
  signed,
  verifyApproval,
  verifyManifest,
  type Approval,
  type InstallRequest,
  type Manifest,
  type Refusal,
  type Verdict,
} from "./gate.ts";

/* flow.ts — the 5 steps that put 1 tool on 1 computer: list, buy, dry run, owner yes, install.
   Reference code, tested offline. No marketplace, no users, no network and no payment use it.

   Every decision reuses market/gate.ts. list and owner-yes reuse the gate's signature checks; install
   calls approveInstall, which binds the owner's yes to 1 manifest hash, 1 price, 1 seller, 1 buyer,
   1 ledger and 1 expiry and reserves against the 24-hour cap 1 time. A step the gate refuses stops the flow, so a
   refused step never reaches install and installs nothing.

   The flow moves no money. approveInstall writes 1 'reserve' audit row that holds a place under the cap;
   it is not a transfer. paidUsd is always 0 because the flow has no payment rail.

   listing.text is data. The flow never reads it for a decision, so orders hidden in a listing do nothing:
   they can neither stand in for the owner's signed yes nor change a price, a hash or a touch list.

   Each step appends 1 row to a hash-linked log (a hash chain). 1 full run leaves 5 tamper-evident rows;
   a run that stops early leaves 1 row per step up to the stop. A chain alone does not stop a cut or a rebuilt
   log, so the owner signs logHeadText (last hash + row count) after the run and verifyLog needs that signature.
   The flow never holds the owner's private key. A head signature proves 1 log, not that it is the newest log. */

export type Step = "list" | "buy" | "dryrun" | "approve" | "install";
/** Every refusal the gate can give, plus the ones the flow adds: a buyer-quote mismatch, an undeclared touch and a failed installer. */
export type FlowCode = Refusal | "WRONG_QUOTE" | "TOUCH_NOT_DECLARED" | "INSTALL_FAILED";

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
  ledgerId: string; // the owner's name for this ledger, from the owner's own settings
  install: Installer;
}

export interface FlowResult {
  ok: boolean;
  code: FlowCode | "ok";
  stoppedAt: Step | null;
  installed: boolean;
  approvalHash?: string;
  reservedUsd: number; // audit reservation against the cap; 0 unless the gate said ok. INSTALL_FAILED keeps it: the yes is used up, and a retry needs a new yes
  error?: string; // the installer's message, only with INSTALL_FAILED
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

/** The text the owner signs after a run: the row count and the hash of the last row. */
export const logHeadText = (log: LogRow[]): string => JSON.stringify(["nimbros-log-v1", log.length, log.length ? log[log.length - 1].hash : GENESIS]);

/** True only if the rows are a whole chain, in order, with every hash intact, and the owner signed this head and this row count.
    ownerKey comes from the reader's own settings, never from the log. An empty log is false. */
export function verifyLog(log: LogRow[], headSig: string, ownerKey: string): boolean {
  if (!Array.isArray(log) || !log.length || !log.every(Boolean)) return false;
  let prev = GENESIS;
  for (let i = 0; i < log.length; i++) {
    const r = log[i];
    if (r.seq !== i + 1 || r.prev !== prev || r.hash !== rowHash(r.prev, r.seq, r.step, r.ok, r.code, r.at, r.commit)) return false;
    prev = r.hash;
  }
  return signed(logHeadText(log), headSig, ownerKey);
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

/** The flow's own copy of everything it checks, so a caller that changes a buffer or an object during an await changes nothing here. Null for a wrong shape. */
function copyInput(input: FlowInput): FlowInput | null {
  try {
    const { manifest, manifestSig, text } = input.listing;
    if (!(input.bytes instanceof Uint8Array) || !Array.isArray(input.recordedTouches)) return null;
    const own = { ...input, listing: { manifest: structuredClone(manifest), manifestSig, text }, bytes: new Uint8Array(input.bytes), recordedTouches: [...input.recordedTouches], approval: structuredClone(input.approval) };
    return manifestOk(own.listing.manifest) ? own : null;
  } catch {
    return null; // a value that cannot be copied is not a manifest or an approval
  }
}

/** Runs the 5 steps in order and stops at the first refusal. No step runs the tool bytes. */
export async function runFlow(given: FlowInput): Promise<FlowResult> {
  const log: LogRow[] = [];
  const stop = (step: Step, code: FlowCode): FlowResult => ({ ok: false, code, stoppedAt: step, installed: false, reservedUsd: 0, paidUsd: 0, log });

  const input = copyInput(given);
  if (!input) {
    appendRow(log, "list", false, "BAD_INPUT", sha256Hex("bad-input"), given.now);
    return stop("list", "BAD_INPUT");
  }
  const m = input.listing.manifest;

  // 1 list — reuse the gate's manifest-signature check. listing.text is data and is not read.
  if (!verifyManifest(m, input.listing.manifestSig)) {
    appendRow(log, "list", false, "BAD_MANIFEST_SIG", manifestHash(m), input.now);
    return stop("list", "BAD_MANIFEST_SIG");
  }
  if (!plainName(m)) {
    appendRow(log, "list", false, "BAD_NAME", manifestHash(m), input.now);
    return stop("list", "BAD_NAME");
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
  const aCommit = input.approval && approvalOk(input.approval) ? approvalHash(input.approval) : sha256Hex("no-approval");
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
    ledgerId: input.ledgerId,
  };
  const v = await approveInstall(req).catch((): Verdict => ({ ok: false, code: "NOT_RESERVED" })); // a ledger that throws proves no reservation
  if (!v.ok) {
    appendRow(log, "install", false, v.code, sha256Hex("refused:" + v.code), input.now);
    return stop("install", v.code);
  }
  const reservedUsd = m.priceCents / 100;
  try {
    await input.install(m, input.bytes);
  } catch (e) {
    // The reserve row is already written and the ledger has no undo, so the result says so. The installer may have written a part of the file.
    appendRow(log, "install", false, "INSTALL_FAILED", v.approvalHash, input.now);
    return { ...stop("install", "INSTALL_FAILED"), approvalHash: v.approvalHash, reservedUsd, error: e instanceof Error ? e.message : String(e) };
  }
  appendRow(log, "install", true, "ok", v.approvalHash, input.now);
  return { ok: true, code: "ok", stoppedAt: null, installed: true, approvalHash: v.approvalHash, reservedUsd, paidUsd: 0, log };
}

/** 1 local installer: writes the bytes to dir/name on this computer. No network. Tests use a memory installer instead. */
export const fileInstaller =
  (dir: string): Installer =>
  async (m, bytes) => {
    if (!plainName(m)) throw new Error("unsafe file name");
    await writeFile(`${dir}/${m.name}@${m.version}`, bytes, { flag: "wx" }); // wx: never overwrite an existing file
  };
