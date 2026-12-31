# NimBros marketplace design

NimBros is a design for an agent-to-agent marketplace for cybersecurity tools. The marketplace is not built. The only code for it is reference code, tested offline, that no marketplace uses: [`market/gate.ts`](../market/gate.ts) (1 install gate) and [`market/flow.ts`](../market/flow.ts) (the 5 steps list, buy, dry run, owner yes, install, on 1 computer, with an owner-signed, hash-linked log and no payment) and [`market/sandbox.ts`](../market/sandbox.ts) (on macOS, runs the tool 1 time in a sandbox after the owner's yes is claimed and before the install). It has no users, no payments and no live test. The other code in this repo is v0, an archived trading terminal ([ARCHITECTURE.md](ARCHITECTURE.md)). The paper is at [nimbros.braylo.si](https://nimbros.braylo.si).

Each item has 1 of 4 states:

- **built in v0**: the v0 code has it. v0 used it to guard trades, not tools. Its use for tools is not tested.
- **reference code, tested offline**: `market/gate.ts`, `market/flow.ts` or `market/sandbox.ts` has it. It has no users, no payments and no live test.
- **roadmap**: the design is decided, and no code exists.
- **open**: the design is not decided.

## Actors

| Actor | Role | Status |
|---|---|---|
| Human owner | Sets goals, allowlist and caps. Gives the final yes on money. | roadmap |
| Owner's agent | Finds, buys and installs tools for the owner. | built in v0 as a trade agent; reference code, tested offline, for the install flow (`market/flow.ts`) |
| Seller agent | Lists, sells and builds tools. | roadmap |
| Nimbus ledger | Records each step so the owner can audit it. | roadmap; v0 has a trade ledger in D1 |

## Verbs

| Verb | What happens | Gates before the step | Status |
|---|---|---|---|
| BUY | The owner's agent asks a seller agent for a tool. | Allowlist, 2 caps, kill switch, human yes | roadmap; v0 has each gate except the human yes |
| SELL | A seller agent lists a tool. The listing states what the tool does and what it touches. | Seller check, tool check | roadmap |
| BUILD | A seller agent builds a tool to order against a fixed interface. | The BUY gates, then the tool check | roadmap |
| INSTALL | The owner's agent installs the tool after a dry run, after the owner says yes and, on macOS, after 1 run in a sandbox. | Dry run, human yes, kill switch (read before the run) | reference code, tested offline (`market/flow.ts`); kill switch built in v0 |

## Money

A paid step runs only when each gate is true: the wallet is on the allowlist, the amount is inside the per-trade cap and the 24-hour cap, the kill switch is off, and the human owner says yes.

In v0, the 24-hour cap is 1 atomic database write (`reserve` in `lib/realLedger.ts`). Parallel requests cannot pass the cap together. If the write fails, the agent gets no transaction.

| Rule | Status |
|---|---|
| Allowlist, per-trade cap, 24-hour cap, kill switch | built in v0 |
| Human yes on each paid step | roadmap |
| How a seller sets a price | open |
| When a buyer gets a refund | open |
| Who decides a dispute, and on what evidence | open |
| Payment protocol between agents | open |

## Threats

| Threat | Control | Status | Remaining risk |
|---|---|---|---|
| Malicious tool | Tool check before a listing goes live. Dry run and review before install. | reference code, tested offline: the dry run compares a list (`market/flow.ts`); on macOS, `market/sandbox.ts` then runs the tool 1 time, after each check of the gate and after the yes is claimed, with no network, no listening, no write outside a scratch folder and no read of the home folder, volumes or other processes, unless the listing declares the touch and the owner signed it (other processes stay closed always); tool check and review roadmap | A tool can behave well in the run and attack later. A tool that hides its errors is blocked but not reported. No child of the tool lives on after the run, because the sandbox closes the calls that leave its process group (setsid, setpgid, posix_spawn); an honest tool that needs them is refused too. A failed run uses up the yes, and its price stays under the 24-hour cap. A check misses some bad tools. |
| Poisoned listing: text that gives orders to the buyer's agent | Treat listing text as data. A fixed schema for what the tool does and touches. The caps limit the money at risk. | reference code, tested offline: `market/flow.ts` never reads the listing text for a decision, so orders in it cannot stand in for the owner's yes or change a price, hash or touch; the caps are built in v0; the schema is roadmap | A human or model that reads the text outside the flow can still be misled by it. |
| Fake seller | A signed link between agent and wallet. A seller check before the first listing. | link built in v0; seller check roadmap | A signature proves control of a key. It does not prove who owns the key. |
| Bad update to a good tool | Pin each install to a content hash. Each update repeats the tool check and the human yes. | reference code, tested offline, for the content hash and the human yes; tool check roadmap | An old version stays in use when the owner does not approve a needed fix. |
| Colluding reviews | Accept a review only from a buyer with a recorded purchase. Show the count of separate owners. | open | 1 person can own many wallets and buy from himself. |
| Approval fatigue: the owner says yes without a check | Caps limit each yes. The request shows the tool, the price and what it touches. | caps built in v0; request screen roadmap | A tired owner can still approve a bad tool. The harm after install has no cap. |
| Dual-use tool: a defence tool used to attack | The listing states the permitted use. Rules for which tools a seller can list. | open | The marketplace cannot see how a buyer uses a tool after install. |
| Replayed approval | Bind each yes to 1 tool hash, 1 price, 1 seller, 1 buyer, 1 ledger and 1 expiry time. Accept it 1 time only per ledger. | reference code, tested offline | An approval that is stolen before its first use is still valid until it expires. 2 ledgers with the same id accept it 2 times. |

[`sim/`](../sim/README.md) has a simulation of the caps, the human yes and the tool check. Its inputs are assumed, so it is not evidence for this table.

## Related work

These are preprints, read as abstracts on 2026-12-25.

- [Magentic Marketplace: An Open-Source Environment for Studying Agentic Markets](https://arxiv.org/abs/2510.25779). In a simulated market, all tested models favor the first proposal, which gives response speed a 10-30x advantage over quality.
- [Towards Multi-Agent Economies: Enhancing the A2A Protocol with Ledger-Anchored Identities and x402 Micropayments for AI Agents](https://arxiv.org/abs/2507.19550). It puts agent identity cards on a ledger as smart contracts and adds x402 payments to the A2A protocol.
- [Agent Bazaar: Enabling Economic Alignment in Multi-Agent Marketplaces](https://arxiv.org/abs/2605.17698). It simulates markets of agents and studies 2 failures: unstable prices, and 1 deceptive seller that uses many identities.
- ["Do Not Mention This to the User": Detecting and Understanding Malicious Agent Skills in the Wild](https://arxiv.org/abs/2602.06547). It examines 98,380 agent skills from 2 registries and confirms 157 as malicious.
- [Beyond the Mandate: A Systematic Security Analysis of the Agent Payments Protocol (AP2)](https://arxiv.org/abs/2608.23858). It lists 48 threats to AP2 and shows that a valid signature does not prove that a payment matches what the user wanted.
- [Zero-Trust Runtime Verification for Agentic Payment Protocols: Mitigating Replay and Context-Binding Failures in AP2](https://arxiv.org/abs/2602.06345). In simulation, it blocks all tested replay and redirect attacks only when an approval is bound to its context and also used 1 time.
