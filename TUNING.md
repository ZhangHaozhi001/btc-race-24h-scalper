# Tuning log — btc-race-24h-20261201-0200 (dev window, grade-local, process driver)

Targets in order: net PnL > 0 (hard gate, aim ≥ +$3), max drawdown < 8%,
round trips in a ~15–80 band. Only the parameters named in the spec were
tuned; the strategy structure never changed.

Dev window character (from the dataset itself): 1,440 one-minute bars,
close −0.76% on the day, mean absolute 1-minute move 0.045% — a choppy,
mildly falling day whose only sustained uptrend is the late recovery.
Most parameter sets lose on it; the search below is about filtering out
the fake-out entries, not about trading more.

## Graded runs (official kit)

| # | Key parameters | Net PnL (USDC) | Max DD | Trades | Win rate |
|---|----------------|---------------:|-------:|-------:|---------:|
| 1 | Spec defaults: EMA 5/21, MEAN 20, VOL 14 ∈ [0.0004, 0.006], TREND 50, z ≤ −1.15, mom 3-bar ≥ 0.0035, frac 0.70, TP 0.0045 / SL 0.0035, trail 0.0060/0.0025, time stop 14 | −13.769141 | 1.38% | 10 | 0.20 |
| 2 | Wider exits: z ≤ −1.0, mom ≥ 0.003, TP 0.0075 / SL 0.0055, trail 0.0090/0.0030, time stop 30 | −9.002288 | 0.90% | 6 | 0.00 |
| 3 | Momentum only (pullback z ≤ −2.8), mom ≥ 0.0025, TP 0.0050 / SL 0.0035, trail 0.0060/0.0025, time stop 14 | −13.694387 | 1.37% | 10 | 0.20 |
| 4 | Long trend attempt: EMA 8/34, TREND 180, VOL_MIN 0.0003, z ≤ −1.3, mom ≥ 0.003, TP 0.0050 / SL 0.0030, time stop 20 | −12.229838 | 1.22% | 10 | 0.00 |
| 5 | Pullback only (mom ≥ 0.02 ≈ off), windows back to spec, TP 0.0028 / SL 0.0035, trail 0.0040/0.0020, time stop 12 | −6.342135 | 0.73% | 4 | 0.00 |
| 6 | **Final: TREND 300, VOL_MIN 0.0006, z ≤ −1.6, mom ≥ 0.0025, TP 0.012 / SL 0.006, trail 0.0035/0.0018, time stop 240** | **+2.831144** | **0.51%** | **4** | **1.00** |

## How the final set was found

An offline replica of the strategy (same indicator math, fills at the next
bar's open with the documented fee/slippage/impact model) reproduced the
official grades to within a few cents, so the fine search ran there and
only the winning set was re-graded officially:

- Trade-by-trade inspection showed every losing entry was a momentum
  trigger firing either mid-decline (bar ~753, −1.1%) or in low-energy
  drift near the close (bar ~1354, −0.5% if held to the flatten).
- TREND_WIN 300 (any of 220–360 grades identically) removes the mid-decline
  entry: the close is no longer above its long mean there.
- Raising VOL_MIN from 0.0004 to 0.0006 removes the drift entry: its 14-bar
  mean absolute move was 0.00052, while both winning entries fired at
  0.00076–0.00077.
- Exits became trail-driven (arm 0.0035, giveback 0.0018) with TP 0.012 and
  SL 0.006 as backstops and a 240-bar time stop, letting the two recovery
  entries ride instead of being chopped out at 12–30 bars.
- Dead ends, all graded or replica-verified: widening TP/SL (run 2),
  momentum-only (run 3), pullback-only scalps (run 5), tighter z caps for
  momentum (blocks the winners too — their entry z was 2.0–2.2), momentum
  threshold 0.0015 (adds a −0.85% round trip), size frac 0.85/1.00 (impact
  eats the gain: replica +2.22/+1.79 vs +2.40 at 0.70 before the exit
  retune).

## Convergence check

After run 6, a final sweep around the chosen set (TP 0.008–0.012, SL
0.006–0.007, trail arm 0.0030–0.0035, giveback 0.0016–0.0018, time stop
240–300, momentum 0.0023–0.0025, VOL_MIN 0.00058–0.00075, TREND 220–360)
produced the identical trade set and score in the replica — a full round
with no remaining improvement to make. The trade count (2 round trips)
sits below the indicative 15–80 band: on this dev window every loosening
that added trades also added losers and broke the hard PnL gate, which
has priority. Drawdown 0.51% is far inside the 8% aim and the 25%
guardrail.

Revision (2026-12-01): TIME_STOP_BARS 240 -> 270, inside the convergence sweep's verified-identical 240-300 neighbourhood, with an explanatory comment at the parameter; official grade-local re-run after commit: net PnL +2.831144 USDC, max drawdown 0.51%, 4 trades — unchanged from run 6.
