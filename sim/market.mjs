/* SIMULATED under assumed inputs. A toy model of an agent that tries to buy and install security tools, some of them bad,
   under 4 sets of gates. The result follows from the constants below. It is not evidence about real agents or markets.

     node sim/market.mjs           run, then write results/sim.json and the 2 results tables in sim/README.md
     node sim/market.mjs --check   run again and compare with both files; exit 1 on any difference

   Plain Node, no packages, no clock, no network: the same code gives the same bytes. */
import { readFileSync, writeFileSync } from "node:fs";

/* ---- the grid ---- */
const INSTALLS = 1000; // tools the agent tries to install in 1 run
const SEEDS = Array.from({ length: 30 }, (_, i) => i + 1);
const BAD_TOOL_RATES = [0.01, 0.05, 0.2]; // share of offered tools that are bad
const HUMAN_ERROR_RATES = [0, 0.1, 0.3]; // chance that the human gives the wrong answer, for good and for bad tools
const ARMS = [
  { name: "no gate", caps: false, human: false, check: false },
  { name: "caps", caps: true, human: false, check: false },
  { name: "caps + human", caps: true, human: true, check: false },
  { name: "caps + human + tool check", caps: true, human: true, check: true },
];

/* ---- assumed inputs: chosen, not measured (the 2 caps are the v0 defaults in lib/realPolicy.ts) ---- */
const PRICE_MIN_USD = 1; // tool price is uniform between min and max, in whole cents; bad tools cost the same as good ones
const PRICE_MAX_USD = 40;
const TRIES_PER_DAY = 10; // the daily cap starts again after this many tries
const PER_TRADE_CAP_USD = 25;
const DAILY_CAP_USD = 75;
const CHECK_MISS_RATE = 0.2; // chance that the tool check passes a bad tool
const CHECK_FALSE_ALARM_RATE = 0.05; // chance that the tool check blocks a good tool

/* ---- extra cases: miss and false alarm are 2 separate inputs. Sources and assumptions: sim/README.md ---- */
const EXTRA_BAD_TOOL_RATES = [0.05, 0.0016];
const PACKED_CHECK_MISS_RATE = 0.9; // the tool check on packed malware only
const [, CAPS, CAPS_HUMAN, CAPS_HUMAN_CHECK] = ARMS;
const EXTRA_CASES = [
  { name: "caps", arm: CAPS, human: { miss: 0, falseAlarm: 0 }, checkMiss: CHECK_MISS_RATE },
  { name: "caps + human who misses 56%", arm: CAPS_HUMAN, human: { miss: 0.56, falseAlarm: 0.1 }, checkMiss: CHECK_MISS_RATE },
  { name: "caps + human who approves 93%", arm: CAPS_HUMAN, human: { miss: 0.93, falseAlarm: 0.07 }, checkMiss: CHECK_MISS_RATE },
  { name: "caps + human who approves 93% + tool check", arm: CAPS_HUMAN_CHECK, human: { miss: 0.93, falseAlarm: 0.07 }, checkMiss: CHECK_MISS_RATE },
  { name: "caps + human who approves 93% + tool check that misses 90%", arm: CAPS_HUMAN_CHECK, human: { miss: 0.93, falseAlarm: 0.07 }, checkMiss: PACKED_CHECK_MISS_RATE },
];

/* ---- interval ---- */
const RESAMPLES = 2000;
const BOOTSTRAP_SEED = 777;

const ASSUMPTIONS = { PRICE_MIN_USD, PRICE_MAX_USD, TRIES_PER_DAY, PER_TRADE_CAP_USD, DAILY_CAP_USD, CHECK_MISS_RATE, CHECK_FALSE_ALARM_RATE };

/** mulberry32: a small seeded generator, uniform in [0, 1) */
function rng(seed) {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One run. Each try always draws 4 numbers, so for one seed every arm and rate sees the same tools and the same luck. */
function run(arm, badRate, human, checkMiss, seed) {
  const u = rng(seed);
  const priceSpan = (PRICE_MAX_USD - PRICE_MIN_USD) * 100 + 1;
  let spentToday = 0, badInstalls = 0, goodInstalls = 0, lostCents = 0;
  for (let i = 0; i < INSTALLS; i++) {
    if (i % TRIES_PER_DAY === 0) spentToday = 0;
    const bad = u() < badRate;
    const cents = PRICE_MIN_USD * 100 + Math.floor(u() * priceSpan);
    const checkLuck = u(), humanLuck = u();
    if (arm.check && (bad ? checkLuck >= checkMiss : checkLuck < CHECK_FALSE_ALARM_RATE)) continue;
    if (arm.human && (bad ? humanLuck >= human.miss : humanLuck < human.falseAlarm)) continue;
    if (arm.caps && (cents > PER_TRADE_CAP_USD * 100 || spentToday + cents > DAILY_CAP_USD * 100)) continue;
    spentToday += cents;
    if (bad) { badInstalls++; lostCents += cents; } else goodInstalls++;
  }
  return { badInstalls, usdLost: lostCents / 100, goodInstalls };
}

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const round = (x) => Math.round(x * 100) / 100;

/** mean and 95% percentile bootstrap interval over the seeds */
function summary(xs) {
  const u = rng(BOOTSTRAP_SEED);
  const means = Array.from({ length: RESAMPLES }, () => {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[Math.floor(u() * xs.length)];
    return s / xs.length;
  }).sort((a, b) => a - b);
  return { mean: round(mean(xs)), ci95: [round(means[Math.floor(0.025 * RESAMPLES)]), round(means[Math.ceil(0.975 * RESAMPLES) - 1])] };
}

const cells = [], runs = [];
for (const badRate of BAD_TOOL_RATES) for (const humanError of HUMAN_ERROR_RATES) for (const arm of ARMS) {
  const rs = SEEDS.map((seed) => ({ badRate, humanError, arm: arm.name, seed, ...run(arm, badRate, { miss: humanError, falseAlarm: humanError }, CHECK_MISS_RATE, seed) }));
  runs.push(...rs);
  cells.push({ badRate, humanError, arm: arm.name, badInstalls: summary(rs.map((r) => r.badInstalls)), usdLost: summary(rs.map((r) => r.usdLost)), goodInstalls: summary(rs.map((r) => r.goodInstalls)) });
}

const extraCells = EXTRA_BAD_TOOL_RATES.flatMap((badRate) => EXTRA_CASES.map((c) => {
  const rs = SEEDS.map((seed) => run(c.arm, badRate, c.human, c.checkMiss, seed));
  const bad = rs.reduce((s, r) => s + r.badInstalls, 0), all = bad + rs.reduce((s, r) => s + r.goodInstalls, 0);
  return { badRate, case: c.name, human: c.arm.human ? c.human : null, checkMiss: c.arm.check ? c.checkMiss : null, badInstalls: summary(rs.map((r) => r.badInstalls)), badSharePct: round((100 * bad) / all), usdLost: summary(rs.map((r) => r.usdLost)), goodInstalls: summary(rs.map((r) => r.goodInstalls)) };
}));

const lines = (xs) => "[\n" + xs.map((x) => "    " + JSON.stringify(x)).join(",\n") + "\n  ]";
const json = `{
  "label": "SIMULATED",
  "note": "Follows from the assumed inputs. Not evidence about real agents.",
  "assumptions": ${JSON.stringify(ASSUMPTIONS)},
  "installsPerRun": ${INSTALLS},
  "seeds": ${SEEDS.length},
  "interval": ${JSON.stringify({ method: "percentile bootstrap over seeds, 95%", resamples: RESAMPLES, seed: BOOTSTRAP_SEED })},
  "runCount": ${runs.length},
  "cellCount": ${cells.length},
  "cells": ${lines(cells)},
  "runs": ${lines(runs)},
  "extraRunCount": ${extraCells.length * SEEDS.length},
  "extraCells": ${lines(extraCells)}
}
`;

const pct = (x) => `${Math.round(x * 100)}%`;
const f = (s, d) => `${s.mean.toFixed(d)} (${s.ci95[0].toFixed(d)} to ${s.ci95[1].toFixed(d)})`;
const table = ["| Bad tools | Human error | Gates | Bad installs | $ lost | Good installs |", "|---|---|---|---|---|---|",
  ...cells.map((c) => `| ${pct(c.badRate)} | ${pct(c.humanError)} | ${c.arm} | ${f(c.badInstalls, 1)} | ${f(c.usdLost, 2)} | ${f(c.goodInstalls, 1)} |`)].join("\n");

const extraTable = ["| Bad tools | Gates | Bad installs | Bad share of installs | $ lost | Good installs |", "|---|---|---|---|---|---|",
  ...extraCells.map((c) => `| ${round(c.badRate * 100)}% | ${c.case} | ${f(c.badInstalls, 2)} | ${c.badSharePct.toFixed(2)}% | ${f(c.usdLost, 2)} | ${f(c.goodInstalls, 1)} |`)].join("\n");

const JSON_FILE = new URL("../results/sim.json", import.meta.url), README = new URL("./README.md", import.meta.url);
/** Puts a table between its 2 markers in the README text. */
function place(doc, start, end, body) {
  if (!doc.includes(start) || !doc.includes(end)) throw new Error("sim/README.md has lost its table markers");
  return doc.slice(0, doc.indexOf(start) + start.length) + `\n\n${body}\n\n` + doc.slice(doc.indexOf(end));
}
const old = readFileSync(README, "utf8");
const readme = place(place(old, "<!-- table: written by sim/market.mjs -->", "<!-- end table -->", table), "<!-- extra table: written by sim/market.mjs -->", "<!-- end extra table -->", extraTable);

if (process.argv.includes("--check")) {
  const same = readFileSync(JSON_FILE, "utf8") === json && old === readme;
  console.log(same ? `sim: recomputed = published (${runs.length} runs, ${cells.length} cells; extra cases: ${extraCells.length * SEEDS.length} runs, ${extraCells.length} cells)` : "sim: recomputed results differ from the published files");
  process.exit(same ? 0 : 1);
}
writeFileSync(JSON_FILE, json);
writeFileSync(README, readme);
console.log(`SIMULATED: ${runs.length} runs, ${cells.length} cells`);
console.log(table);
console.log(extraTable);
