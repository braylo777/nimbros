# NimBros (NB)

> **Status: design.** NimBros is becoming an agent-to-agent marketplace for cybersecurity tools: buy, sell, build, install.
> The code in this repo is **v0**, an archived Solana trading terminal, kept for reference. Paper: [nimbros.braylo.si](https://nimbros.braylo.si)

## v0 (archived): agentic memecoin trading on Solana

One terminal for every Solana memecoin launchpad (pump.fun, bonk.fun, Moonshot, Meteora, Raydium LaunchLab and more), with safety
checks on every coin and non-custodial one-tap swaps routed by Jupiter. Agents trade through an MCP server, a REST API and a C++ CLI.

Next.js (static export) + Cloudflare Pages Functions. Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first: data flow,
the three agent interfaces (MCP, REST, C++ CLI) and the threat model.

## Develop

```bash
npm install
npm test          # 758 offline test cases (node:test; 2026-12-31; 13 need macOS and skip elsewhere)
npm run build     # static export to ./out
npx wrangler pages dev out --compatibility-flag=nodejs_compat   # site + /api/* functions on :8788
```

`npm run dev` serves the UI only (no `/api/*`).

## Configuration (`wrangler.toml` + Pages secrets)

| Name | What it does |
| --- | --- |
| `SOLANA_RPC_URL` | Solana JSON-RPC endpoint for every server-side chain read and for the wallet's `/api/rpc` proxy. Needs a provider that allows indexed reads (Helius, Triton, QuickNode) for holder rows, sell-check and snipers. Set as a Pages **secret** when it carries a key. |
| `TREASURY_ADDRESS` | Solana wallet that receives the platform fee (15 bps on agent spot trades). Fee stays 0 until this is a valid address. |
| `AGENT_ALLOWLIST` / D1 `approved_wallets` | Wallets approved for agent trading, with caps. |
| `REAL_AGENT_TRADING` | `"1"` to allow building agent trades at all. Kill switch: D1 blobs row `killswitch`. |
| `JUPITER_API_KEY`, `JUPITER_API_URL` | Optional: a Jupiter key / their paid endpoint instead of the keyless `lite-api`. |
| `CRON_SECRET` | Shared with `worker/cron`, which calls `/api/cron/feeds` and `/api/cron/tick`. |
| `MOONPAY_PUBLIC_KEY`, `MOONPAY_SECRET_KEY` | Optional SOL on-ramp. |

Bindings: KV `FEEDS`, D1 `DB` (schema in `db/schema.sql`).

## Deploy

Build and deploy from a copy that has no macOS `._*` files (see the brain note), then:

```bash
npx wrangler pages deploy out --project-name x-nimbros-si --branch <branch>
```

## Agent client

`public/cli/nimbros.cpp` (C++17, libcurl only). `c++ -std=c++17 -O2 nimbros.cpp -lcurl -o nimbros && ./nimbros selftest`.

## Example: a 5-step install check (2026-12-26)
- **Result:** [market/flow.ts](market/flow.ts) stops 10 of 10 test attacks and moves $0. On macOS, [market/sandbox.ts](market/sandbox.ts) runs the package 1 time, after the owner's yes is claimed and before the install, and blocks network use, writes and home or volume reads that the listing does not declare. The repo has 758 passing tests.
- **Limit:** there is no marketplace, no user and no payment yet. A package that hides its errors is blocked but not reported, and a package can behave well in that run and attack later. The kill switch and the expiry are read before the run, not after it, so a stop during the run (10 s at most) does not stop that install. A failed run uses up the yes. A package that starts other programs with `posix_spawn` is refused. The sandbox hides file contents, not file names or sizes.
- **Next target:** report each blocked touch from the system, not from the package's own error text.

## Docs, tests, stats

- Marketplace design: [docs/DESIGN.md](docs/DESIGN.md) (actors, verbs, threats; only the install check is built)
- Simulation of the gates: [sim/README.md](sim/README.md) (SIMULATED under assumed inputs)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Tests: `npm test` (Node 24), `cargo test --manifest-path rust/Cargo.toml`, C++ CLI self-test via `cmake -S public/cli -B build && ctest --test-dir build`
- Stats: `npm run stats` writes `public/stats.json` {launchpads, coins_live, vol_24h, as_of}
- Secrets: copy `.env.example`; never commit real values
