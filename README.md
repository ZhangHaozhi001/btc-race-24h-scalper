[![make.fun bounty](https://make.fun/badge/btc-race-24h-20261201-0200.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261201-0200/ZhangHaozhi001/btc-race-24h-scalper/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261201-0200/ZhangHaozhi001/btc-race-24h-scalper/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200)

# BTC Race 24h — Volatility-Gated Pullback Scalper with Momentum Confirmation

A deterministic, long-only CBBTC bot for the `agent-fun/bars-replay/v1`
protocol (make.fun btc-race-24h-20261201-0200). It trades one position at a
time, only inside a confirmed long-window uptrend, and only when realised
volatility sits in a healthy band — dead chop and chaos are both skipped.

## Strategy

Indicators are maintained incrementally (ring buffers and running sums), so
every bar costs O(1) amortised work and the action log is byte-for-byte
reproducible: no clock, no randomness, no I/O.

- **Regime filter** — the close must sit above its 300-bar SMA and the fast
  EMA (5) above the slow EMA (21). Shorter trend windows were graded and
  admitted mid-day fake-outs; the long window keeps only sustained uptrends.
- **Volatility gate** — the 14-bar mean absolute bar-to-bar move must lie in
  [0.0006, 0.0060]. The lower bound turned out to be the decisive filter on
  the dev window: the losing entries all fired in low-energy drift just
  under it, the winners in genuine expansion just above it.
- **Trigger A (pullback)** — the 20-bar z-score drops to −1.6 or below inside
  the uptrend: buy the dip for the snap-back.
- **Trigger B (momentum)** — the 3-bar return reaches +0.25% with the fast
  EMA rising and z ≤ +2.2, so the bot joins strength without chasing a
  vertical spike.
- **Size** — 70% of current equity per entry, capped by cash; at the pool
  depth in this race that keeps one-way price impact near 5 bps.

## Exits (whole position, first match wins)

- **Trailing stop** — armed once the peak close since entry is +0.35% above
  the entry price; exits when the close gives back 0.18% from that peak.
  This is the exit that actually fires for trend-riding entries.
- **Take profit** — +1.2% over the book cost basis (a backstop; the trail
  normally exits first).
- **Stop loss** — −0.6% under the book cost basis.
- **Time stop** — 240 bars.
- The entry reference is the position's cost basis taken from the harness
  account state, so it matches the books after the fill actually lands.

## Risk controls

- 3-bar cooldown after every exit.
- Drawdown breaker: equity 3% under its running peak pauses entries for
  90 bars; 6% under the peak pauses entries for the rest of the run.
- No new entries during warm-up or in the final 15 bars of the scored
  window (a fresh entry would donate its fees to the forced flatten).

## Dev-window result

Graded locally with the official kit (`grade-local`, process driver):
net PnL **+2.831144 USDC**, max drawdown **0.51%**, 4 trades, win rate
1.00 — see `TUNING.md` for the full parameter search that led here.

## Layout

- `main.ts` — the bot (hand-written for this race).
- `vendor/makefun-bars.ts` — the official kit SDK shim, vendored
  byte-for-byte.
- `TUNING.md` — every graded parameter set and its score.
