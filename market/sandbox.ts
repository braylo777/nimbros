import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

/* sandbox.ts — runs 1 tool 1 time on macOS under /usr/bin/sandbox-exec and says if it stayed inside what is open.
   Reference code, tested offline. The profile denies everything, then opens: a new scratch folder, the system
   folders (read and start programs) and each declared touch that the caller passes in `open`:
     "network"      outgoing IP connections and DNS
     "listen"       a server that accepts IP connections
     "read:/path"   reads of 1 real path and what is below it
     "write:/path"  reads and writes of 1 real path and what is below it
   Any other touch text, for example "disk", opens nothing. The run gets an empty environment, no input and 10 seconds.

   Limits:
   - The kernel blocks an undeclared touch. This file learns of it only from the tool: from its exit code or its error
     text. A tool that hides its errors is blocked but not reported.
   - `touches` is what was open in a clean run. It is not proof that the tool used it.
   - A tool can behave well here and attack after the install. A closed path still shows its size and date.
   - No tool process lives on after the run: the profile denies setsid, setpgid and posix_spawn, so each child stays in
     the process group that the end of the run kills. A tool that needs 1 of these 3 calls fails here,
     for example popen, xargs and the system function of awk.
   - The tool can read 16 named system values (processor, memory, system version). All others and the
     information on other processes are closed, because the system gives the environment of every process of the user there.
     macOS needs both rules: 1 of them alone leaves it open.
   - No limit on memory or on the size of the scratch folder.
   - Apple marks sandbox-exec as deprecated. If it is missing, the answer is NO_SANDBOX and the tool does not run. */

export type SandboxRefusal = "NO_SANDBOX" | "TOUCH_NOT_DECLARED" | "TOOL_FAILED" | "TOOL_TIMEOUT";
export type SandboxResult = { ok: true; touches: string[] } | { ok: false; code: SandboxRefusal };
/** Runs the bytes with only the touches in `open` allowed. */
export type Sandbox = (bytes: Uint8Array, open: readonly string[]) => Promise<SandboxResult>;

const BASE = `(version 1)
(deny default)
(allow process-fork)
(allow signal (target same-sandbox))
(deny process-info*)
(allow process-info* (target self))
(deny syscall-unix (syscall-number SYS_setsid SYS_setpgid SYS_posix_spawn))
(allow file-read-metadata)
(allow sysctl-read (sysctl-name "hw.activecpu" "hw.logicalcpu" "hw.machine" "hw.memsize" "hw.ncpu" "hw.pagesize" "hw.pagesize_compat" "hw.physicalcpu"
  "kern.argmax" "kern.maxfilesperproc" "kern.ngroups" "kern.osproductversion" "kern.osrelease" "kern.ostype" "kern.osversion" "kern.version"))
(allow process-exec (subpath "/bin") (subpath "/sbin") (subpath "/usr") (subpath (param "BOX")))
(allow file-read* (literal "/") (subpath "/bin") (subpath "/sbin") (subpath "/usr") (subpath "/System") (subpath "/private/etc")
  (subpath "/private/var/db/dyld") (subpath "/private/var/select") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-write-data (literal "/dev/null") (literal "/dev/zero"))
(deny file-read* file-write* (subpath "/System/Volumes"))
(allow file-read* file-write* (subpath (param "BOX")))
`;
const NETWORK = `(allow system-socket)
(allow network-outbound (remote ip "*:*") (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
(allow mach-lookup (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration"))
`;
const LISTEN = `(allow system-socket)
(allow network-bind network-inbound (local ip "*:*"))
`;

/** The profile and its parameters. Seller text goes only into parameters, never into the profile text. */
function profile(box: string, open: readonly string[]): string[] {
  let text = BASE;
  const params = ["-D", `BOX=${box}`];
  open.forEach((touch, i) => {
    if (touch === "network") text += NETWORK;
    if (touch === "listen") text += LISTEN;
    const path = /^(read|write):(\/[^\0]+)$/.exec(touch);
    if (!path) return;
    params.push("-D", `P${i}=${path[2]}`);
    text += `(allow file-read*${path[1] === "write" ? " file-write*" : ""} (subpath (param "P${i}")))\n`;
  });
  return [...params, "-p", text];
}

const DENIED = /operation not permitted|permission denied|EPERM|EACCES/i;

/** Starts the tool in its own process group, so the end of the run stops its children too. */
function run(exec: string, args: string[], cwd: string, limitMs: number): Promise<"ok" | SandboxRefusal> {
  return new Promise((done) => {
    const child = spawn(exec, args, { cwd, env: {} as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let denied = false,
      noSandbox = false,
      late = false;
    /** Kills the group. True when no process is left in it. */
    const stopGroup = (): boolean => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
        return !child.pid;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ESRCH";
      }
    };
    for (const stream of [child.stdout, child.stderr]) {
      let tail = ""; // only the last characters stay in memory, so a tool that prints without end cannot fill it
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        tail += chunk;
        denied ||= DENIED.test(tail);
        noSandbox ||= stream === child.stderr && tail.startsWith("sandbox-exec: ");
        tail = tail.slice(-64);
      });
    }
    const timer = setTimeout(() => {
      late = true;
      stopGroup();
    }, limitMs);
    child.on("error", () => {
      clearTimeout(timer);
      done("NO_SANDBOX");
    });
    const closed = new Promise((r) => child.on("close", r));
    child.on("exit", async (code) => {
      clearTimeout(timer);
      let left = 100; // a child that starts during a kill needs a second kill, so repeat until the group is empty, for 2 seconds at most
      while (!stopGroup() && left-- > 0) await sleep(20);
      await Promise.race([closed, sleep(500)]); // the last output
      child.stdout.destroy();
      child.stderr.destroy();
      done(late || left < 0 ? "TOOL_TIMEOUT" : noSandbox ? "NO_SANDBOX" : denied ? "TOUCH_NOT_DECLARED" : code === 0 ? "ok" : "TOOL_FAILED");
    });
  });
}

/** Makes the runner. Both arguments have the value for normal use; tests change them. */
export function macSandbox(exec = "/usr/bin/sandbox-exec", limitMs = 10_000): Sandbox {
  return async (bytes, open) => {
    let box = "";
    try {
      if (process.platform !== "darwin") return { ok: false, code: "NO_SANDBOX" };
      accessSync(exec, constants.X_OK);
      box = await realpath(await mkdtemp(`${tmpdir()}/nimbros-`));
      await writeFile(`${box}/tool`, bytes, { mode: 0o700, flag: "wx" });
      const r = await run(exec, [...profile(box, open), `${box}/tool`], box, limitMs);
      return r === "ok" ? { ok: true, touches: [...open] } : { ok: false, code: r };
    } catch {
      return { ok: false, code: "NO_SANDBOX" }; // no sandbox and no scratch folder both mean: the tool did not run
    } finally {
      if (box) await rm(box, { recursive: true, force: true }).catch((e: Error) => console.warn(`scratch folder ${box} stays: ${e.message}`));
    }
  };
}
