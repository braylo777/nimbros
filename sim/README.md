SIMULATED under assumed inputs.

# Marketplace gate simulation

The model has 1 agent that tries to install 1,000 security tools. Some tools are bad. Four sets of gates decide which installs go through.
The result follows from the assumptions below. It is not evidence about real agents, real sellers or real tools.

## Run

```bash
node sim/market.mjs           # writes results/sim.json and the table below
node sim/market.mjs --check   # recomputes and compares; exit 0 = equal
```

## Grid

- Bad tools: 1%, 5% and 20% of the tools on offer.
- Human error: 0%, 10% and 30%. The human gives the wrong answer at this rate for good tools and for bad tools.
- Gates: no gate; caps; caps + human; caps + human + tool check.
- Seeds: 1 to 30. For one seed, each set of gates sees the same tools.

## Assumed inputs

Each input is a named constant in `sim/market.mjs`. We chose the values. We did not measure them.

| Constant | Value | Meaning |
|---|---|---|
| `PRICE_MIN_USD`, `PRICE_MAX_USD` | 1, 40 | The tool price is uniform in this range. Bad tools cost the same as good tools. |
| `TRIES_PER_DAY` | 10 | The daily cap starts again after 10 tries. |
| `PER_TRADE_CAP_USD` | 25 | The v0 default cap for 1 trade. |
| `DAILY_CAP_USD` | 75 | The v0 default cap for 24 hours. |
| `CHECK_MISS_RATE` | 0.2 | The tool check passes a bad tool at this rate. |
| `CHECK_FALSE_ALARM_RATE` | 0.05 | The tool check blocks a good tool at this rate. |

The model also assumes that each error is independent. Real attackers adapt, and a tired human makes errors in groups.

## Results

Each cell is the mean of 30 seeds, with a 95% bootstrap interval (2,000 resamples, seed 777).
"$ lost" is the price paid for bad tools. It does not include the damage that a bad tool does after install.

<!-- table: written by sim/market.mjs -->

| Bad tools | Human error | Gates | Bad installs | $ lost | Good installs |
|---|---|---|---|---|---|
| 1% | 0% | no gate | 10.0 (8.9 to 11.2) | 207.24 (183.51 to 232.56) | 990.0 (988.8 to 991.1) |
| 1% | 0% | caps | 5.0 (4.4 to 5.7) | 64.78 (55.18 to 74.96) | 507.2 (503.4 to 510.9) |
| 1% | 0% | caps + human | 0.0 (0.0 to 0.0) | 0.00 (0.00 to 0.00) | 509.0 (505.1 to 513.0) |
| 1% | 0% | caps + human + tool check | 0.0 (0.0 to 0.0) | 0.00 (0.00 to 0.00) | 494.0 (490.4 to 497.7) |
| 1% | 10% | no gate | 10.0 (8.9 to 11.2) | 207.24 (183.51 to 232.56) | 990.0 (988.8 to 991.1) |
| 1% | 10% | caps | 5.0 (4.4 to 5.7) | 64.78 (55.18 to 74.96) | 507.2 (503.4 to 510.9) |
| 1% | 10% | caps + human | 0.7 (0.5 to 0.9) | 8.58 (5.09 to 12.30) | 476.5 (472.0 to 481.0) |
| 1% | 10% | caps + human + tool check | 0.1 (0.0 to 0.2) | 1.48 (0.00 to 3.56) | 459.8 (455.7 to 464.0) |
| 1% | 30% | no gate | 10.0 (8.9 to 11.2) | 207.24 (183.51 to 232.56) | 990.0 (988.8 to 991.1) |
| 1% | 30% | caps | 5.0 (4.4 to 5.7) | 64.78 (55.18 to 74.96) | 507.2 (503.4 to 510.9) |
| 1% | 30% | caps + human | 2.0 (1.6 to 2.4) | 26.35 (19.81 to 33.02) | 396.1 (391.3 to 401.0) |
| 1% | 30% | caps + human + tool check | 0.4 (0.2 to 0.6) | 5.86 (2.75 to 9.14) | 379.8 (375.5 to 384.3) |
| 5% | 0% | no gate | 50.5 (48.0 to 53.1) | 1046.89 (985.21 to 1113.16) | 949.5 (946.9 to 952.0) |
| 5% | 0% | caps | 26.0 (24.2 to 27.8) | 326.12 (301.24 to 350.29) | 486.2 (482.1 to 490.3) |
| 5% | 0% | caps + human | 0.0 (0.0 to 0.0) | 0.00 (0.00 to 0.00) | 496.3 (492.1 to 500.4) |
| 5% | 0% | caps + human + tool check | 0.0 (0.0 to 0.0) | 0.00 (0.00 to 0.00) | 480.9 (477.0 to 484.9) |
| 5% | 10% | no gate | 50.5 (48.0 to 53.1) | 1046.89 (985.21 to 1113.16) | 949.5 (946.9 to 952.0) |
| 5% | 10% | caps | 26.0 (24.2 to 27.8) | 326.12 (301.24 to 350.29) | 486.2 (482.1 to 490.3) |
| 5% | 10% | caps + human | 2.9 (2.3 to 3.4) | 34.39 (28.48 to 40.43) | 462.3 (457.8 to 466.8) |
| 5% | 10% | caps + human + tool check | 0.4 (0.2 to 0.6) | 4.90 (1.82 to 8.65) | 446.1 (442.2 to 450.2) |
| 5% | 30% | no gate | 50.5 (48.0 to 53.1) | 1046.89 (985.21 to 1113.16) | 949.5 (946.9 to 952.0) |
| 5% | 30% | caps | 26.0 (24.2 to 27.8) | 326.12 (301.24 to 350.29) | 486.2 (482.1 to 490.3) |
| 5% | 30% | caps + human | 8.7 (7.6 to 9.8) | 108.51 (94.20 to 122.07) | 381.8 (377.2 to 386.6) |
| 5% | 30% | caps + human + tool check | 1.6 (1.2 to 2.2) | 21.17 (14.06 to 29.40) | 366.3 (362.3 to 370.7) |
| 20% | 0% | no gate | 195.4 (191.4 to 199.1) | 4033.67 (3935.04 to 4132.49) | 804.6 (800.9 to 808.6) |
| 20% | 0% | caps | 98.9 (96.0 to 101.8) | 1212.09 (1167.79 to 1254.43) | 413.2 (409.3 to 417.3) |
| 20% | 0% | caps + human | 0.0 (0.0 to 0.0) | 0.00 (0.00 to 0.00) | 442.3 (438.1 to 446.8) |
| 20% | 0% | caps + human + tool check | 0.0 (0.0 to 0.0) | 0.00 (0.00 to 0.00) | 426.1 (422.1 to 430.3) |
| 20% | 10% | no gate | 195.4 (191.4 to 199.1) | 4033.67 (3935.04 to 4132.49) | 804.6 (800.9 to 808.6) |
| 20% | 10% | caps | 98.9 (96.0 to 101.8) | 1212.09 (1167.79 to 1254.43) | 413.2 (409.3 to 417.3) |
| 20% | 10% | caps + human | 10.5 (9.3 to 11.6) | 134.90 (118.97 to 150.42) | 407.4 (402.8 to 412.0) |
| 20% | 10% | caps + human + tool check | 1.9 (1.5 to 2.3) | 24.76 (18.43 to 31.08) | 392.7 (388.3 to 397.1) |
| 20% | 30% | no gate | 195.4 (191.4 to 199.1) | 4033.67 (3935.04 to 4132.49) | 804.6 (800.9 to 808.6) |
| 20% | 30% | caps | 98.9 (96.0 to 101.8) | 1212.09 (1167.79 to 1254.43) | 413.2 (409.3 to 417.3) |
| 20% | 30% | caps + human | 32.9 (31.0 to 34.6) | 419.43 (393.31 to 443.33) | 328.5 (323.8 to 333.0) |
| 20% | 30% | caps + human + tool check | 6.3 (5.5 to 7.2) | 83.24 (71.04 to 97.65) | 316.9 (312.7 to 321.0) |

<!-- end table -->

## How to read it

- Human error changes only the 2 sets of gates that have a human.
- At 0% human error, the human stops each bad tool by definition. The interval 0 to 0 is an assumption, not a finding.
- Caps know nothing about tool quality. They reduce bad installs only because they reduce all installs.
- Caps, the tool check and a human who makes errors also block good tools. Read the last column with the others.
