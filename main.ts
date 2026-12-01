// Volatility-gated pullback scalper with momentum confirmation.
// CBBTC, long only, one position at a time. All indicators are updated
// incrementally (ring buffers + running sums), so each bar costs O(1).
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// ---- tunable parameters (see TUNING.md for the grade log) ----
const EMA_FAST = 5;
const EMA_SLOW = 21;
const MEAN_WIN = 20;
const VOL_WIN = 14;
const TREND_WIN = 300;
const VOL_MIN = 0.0006;
const VOL_MAX = 0.0060;
const Z_PULLBACK = -1.6;
const MOM_RET_3 = 0.0025;
const Z_MOM_CAP = 2.2;
const NOTIONAL_FRAC = 0.70;
const BUY_SLIP_BPS = 40;
const SELL_SLIP_BPS = 60;
const TAKE_PROFIT = 0.012;
const STOP_LOSS = 0.006;
const TRAIL_ARM = 0.0035;
const TRAIL_GIVEBACK = 0.0018;
const TIME_STOP_BARS = 270; // neighbourhood scan verified: 240-300 all grade identically (see TUNING.md)
const COOLDOWN_BARS = 3;
const DD_SOFT = 0.97;
const DD_SOFT_BARS = 90;
const DD_HARD = 0.94;
const SCORED_BARS = 1440;
const END_GUARD_BARS = 15;

// ---- incremental indicator state ----
const RING = 256;
const closes = new Float64Array(RING);
let barCount = 0;
let prevClose = 0;
let emaFast = 0;
let emaSlow = 0;
let emaFastPrev = 0;

// Windowed sums for the mean window (SMA + variance) and the trend window.
const meanRing = new Float64Array(MEAN_WIN);
let meanIdx = 0;
let meanFilled = 0;
let meanSum = 0;
let meanSqSum = 0;
const trendRing = new Float64Array(TREND_WIN);
let trendIdx = 0;
let trendFilled = 0;
let trendSum = 0;
// Ring of absolute bar-to-bar percentage moves for the volatility proxy.
const volRing = new Float64Array(VOL_WIN);
let volIdx = 0;
let volFilled = 0;
let volSum = 0;

// ---- trade / risk bookkeeping ----
let wasInPosition = false;
let entryPrice = 0;
let entrySeq = -1;
let peakSinceEntry = 0;
let cooldownUntil = -1;
let breakerUntil = -1;
let breakerHard = false;
let equityPeak = 0;

function pushClose(close: number): void {
  closes[barCount % RING] = close;
  barCount += 1;

  // EMA updates (seeded with the first close).
  if (barCount === 1) {
    emaFast = close;
    emaSlow = close;
  } else {
    emaFastPrev = emaFast;
    const kf = 2 / (EMA_FAST + 1);
    const ks = 2 / (EMA_SLOW + 1);
    emaFast = emaFast + kf * (close - emaFast);
    emaSlow = emaSlow + ks * (close - emaSlow);
  }

  // Mean window: swap the outgoing close for the incoming one.
  if (meanFilled === MEAN_WIN) {
    const out = meanRing[meanIdx]!;
    meanSum -= out;
    meanSqSum -= out * out;
  } else {
    meanFilled += 1;
  }
  meanRing[meanIdx] = close;
  meanIdx = (meanIdx + 1) % MEAN_WIN;
  meanSum += close;
  meanSqSum += close * close;

  // Trend window, same ring trick.
  if (trendFilled === TREND_WIN) {
    trendSum -= trendRing[trendIdx]!;
  } else {
    trendFilled += 1;
  }
  trendRing[trendIdx] = close;
  trendIdx = (trendIdx + 1) % TREND_WIN;
  trendSum += close;

  // Volatility proxy from the move into this bar.
  if (prevClose > 0) {
    const move = Math.abs(close / prevClose - 1);
    if (volFilled === VOL_WIN) {
      volSum -= volRing[volIdx]!;
    } else {
      volFilled += 1;
    }
    volRing[volIdx] = move;
    volIdx = (volIdx + 1) % VOL_WIN;
    volSum += move;
  }
  prevClose = close;
}

function closeBarsAgo(n: number): number {
  // Close n bars before the latest one; caller guarantees enough history.
  return closes[(barCount - 1 - n) % RING]!;
}

function onBatch(state: BarsState, _batch: Batch): OrderInput[] {
  const closeRaw = state.close(SYMBOL);
  if (closeRaw === null) return [];
  const sym = state.symbols.get(SYMBOL);
  if (sym === undefined) return [];
  const close = Number(closeRaw) / 10 ** sym.price_scale;

  pushClose(close);

  // Equity peak and the drawdown breaker are evaluated on every batch.
  const equity = Number(state.equity);
  if (equity > equityPeak) equityPeak = equity;
  if (equityPeak > 0) {
    if (equity <= equityPeak * DD_HARD) {
      breakerHard = true;
    } else if (equity <= equityPeak * DD_SOFT) {
      const until = state.seq + DD_SOFT_BARS;
      if (until > breakerUntil) breakerUntil = until;
    }
  }

  const pos = state.positions.get(SYMBOL);
  const inPosition = pos !== undefined && pos.qty > 0n;

  // Detect the fill landing: a fresh position adopts the book cost basis
  // as its entry reference, exactly as the harness accounts for it.
  if (inPosition && !wasInPosition) {
    const p = pos!;
    // cost (USDC, 1e6 scale) over qty (1e8 scale) -> USDC price.
    entryPrice = (Number(p.cost) / Number(p.qty)) * 100;
    entrySeq = state.seq;
    peakSinceEntry = close;
  }
  // Detect the exit landing so the cooldown starts from the flat bar.
  if (!inPosition && wasInPosition) {
    cooldownUntil = state.seq + COOLDOWN_BARS;
    entryPrice = 0;
    entrySeq = -1;
    peakSinceEntry = 0;
  }
  wasInPosition = inPosition;

  if (state.seq < state.warmupBars) return [];

  // ---- exit logic: whole position, first matching rule wins ----
  if (inPosition) {
    if (close > peakSinceEntry) peakSinceEntry = close;
    let exit = false;
    if (close >= entryPrice * (1 + TAKE_PROFIT)) exit = true;
    else if (close <= entryPrice * (1 - STOP_LOSS)) exit = true;
    else if (
      peakSinceEntry >= entryPrice * (1 + TRAIL_ARM) &&
      close <= peakSinceEntry * (1 - TRAIL_GIVEBACK)
    ) exit = true;
    else if (entrySeq >= 0 && state.seq - entrySeq >= TIME_STOP_BARS) exit = true;
    if (exit) {
      return [{ side: 'sell', symbol: SYMBOL, qty: pos!.qty, max_slippage_bps: SELL_SLIP_BPS }];
    }
    return [];
  }

  // ---- entry logic (flat only) ----
  if (breakerHard || state.seq <= breakerUntil) return [];
  if (state.seq <= cooldownUntil) return [];
  if (state.seq >= state.warmupBars + SCORED_BARS - END_GUARD_BARS) return [];
  if (meanFilled < MEAN_WIN || trendFilled < TREND_WIN || volFilled < VOL_WIN) return [];
  if (barCount <= 3) return [];

  const sma = meanSum / MEAN_WIN;
  const variance = meanSqSum / MEAN_WIN - sma * sma;
  const sd = Math.sqrt(variance > 0 ? variance : 0);
  if (sd <= 0) return [];
  const z = (close - sma) / sd;
  const smaTrend = trendSum / TREND_WIN;
  const vol = volSum / VOL_WIN;

  if (close <= smaTrend) return [];
  if (emaFast <= emaSlow) return [];
  if (vol < VOL_MIN || vol > VOL_MAX) return [];

  const pullback = z <= Z_PULLBACK;
  const ret3 = close / closeBarsAgo(3) - 1;
  const momentum = ret3 >= MOM_RET_3 && emaFast > emaFastPrev && z <= Z_MOM_CAP;
  if (!pullback && !momentum) return [];

  const notional = (state.equity * BigInt(Math.round(NOTIONAL_FRAC * 10000))) / 10000n;
  const spend = notional < state.cash ? notional : state.cash;
  if (spend < 1_000_000n) return [];
  return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: BUY_SLIP_BPS }];
}

await runBars({ onBatch });
