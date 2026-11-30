// BTC 24h race bot: parametrized single-asset trend / breakout engine.
// Original strategy written for btc-race-24h-20261130-0200 from RULES.txt only.
// Deterministic: no clock, no randomness, no network; all decisions from bar closes.
import { runBars } from "./vendor/makefun-bars.ts";

const SYM = "CBBTC";

// ---- strategy parameters (one variant = one set of values) ----
const MODE = "donchian"; // donchian | volbreak | pullback | zscore | ema | stair | combo
const FAST = 12;
const SLOW = 48;
const LOOK = 60;
const BREAK_BPS = 15;
const RET_BPS = 40;
const ZSCORE_K = 1.5;
const PULL_BPS = 60;
const FRAC_BPS = 7000;
const TP_BPS = 180;
const SL_BPS = 50;
const TRAIL_BPS = 100;
const MAX_HOLD = 240;
const COOLDOWN = 10;
const MIN_SPREAD_BPS = 20;
const STAIR_BARS = 4;
const RETLOOK_BPS = 100;
const LAST_ENTRY_SEQ = 1380;

const BPS = 10000;

let closes: number[] = [];
let fastEma = 0;
let slowEma = 0;
let prevFast = 0;
let prevSlow = 0;
let emaReady = false;
let entryPrice = 0;
let entrySeq = -1;
let peakSinceEntry = 0;
let lastExitSeq = -10000;
let stopped = false;
let peakEquity = 1000;
let holding = false;

function mean(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function stddev(xs: number[], m: number): number {
  let s = 0;
  for (const x of xs) {
    const d = x - m;
    s += d * d;
  }
  return Math.sqrt(s / xs.length);
}

function highest(xs: number[]): number {
  let h = -Infinity;
  for (const x of xs) if (x > h) h = x;
  return h;
}

function prevWindow(n: number): number[] {
  // closes excluding the current bar, last n of them
  return closes.slice(Math.max(0, closes.length - 1 - n), closes.length - 1);
}

await runBars({
  onBatch(state, batch) {
    // Track fills first: a filled buy sets the entry price; a filled sell clears it.
    for (const f of batch.fills) {
      if (f.symbol !== SYM || f.status !== "filled") continue;
      if (f.side === "buy") {
        entryPrice = Number(f.price);
        entrySeq = state.seq;
        peakSinceEntry = entryPrice;
        holding = true;
      } else if (f.side === "sell") {
        holding = false;
        entryPrice = 0;
        lastExitSeq = state.seq;
      }
    }
    // Fall back to the account position if a fill was missed for any reason.
    const pos = state.positions.get(SYM);
    const qty = pos ? pos.qty : 0n;
    if (qty > 0n && !holding && entryPrice === 0) {
      // Position exists but no recorded entry: use cost as entry proxy.
      const cost = Number(pos.cost);
      const q = Number(qty);
      if (q > 0 && cost > 0) {
        entryPrice = (cost * 1e7) / q;
        entrySeq = state.seq;
        peakSinceEntry = entryPrice;
        holding = true;
      }
    }
    if (qty === 0n) holding = false;

    const bar = batch.bars.find((b) => b.symbol === SYM);
    if (!bar) return [];
    const close = Number(bar.c);
    const open = Number(bar.o);
    if (close <= 0) return [];
    closes.push(close);
    if (closes.length > 400) closes.splice(0, closes.length - 400);

    // Equity drawdown guard: stop opening new trades after a 15% equity drawdown.
    const equityUsd = Number(state.equity) / 1e6;
    if (equityUsd > peakEquity) peakEquity = equityUsd;
    if (peakEquity > 0 && equityUsd < peakEquity * 0.85) stopped = true;

    // EMA bookkeeping.
    const kF = 2 / (FAST + 1);
    const kS = 2 / (SLOW + 1);
    if (!emaReady) {
      fastEma = close;
      slowEma = close;
      prevFast = close;
      prevSlow = close;
      emaReady = true;
    } else {
      prevFast = fastEma;
      prevSlow = slowEma;
      fastEma = close * kF + fastEma * (1 - kF);
      slowEma = close * kS + slowEma * (1 - kS);
    }
    if (close > peakSinceEntry) peakSinceEntry = close;

    // ---- exit logic (only when holding) ----
    if (holding && qty > 0n && entryPrice > 0) {
      const pnlBps = ((close - entryPrice) / entryPrice) * BPS;
      const trailHit = peakSinceEntry > 0 && close <= peakSinceEntry * (1 - TRAIL_BPS / BPS);
      const heldBars = state.seq - entrySeq;
      let exit = false;
      if (pnlBps >= TP_BPS) exit = true;
      if (pnlBps <= -SL_BPS) exit = true;
      if (trailHit && pnlBps > 0) exit = true;
      if (heldBars >= MAX_HOLD) exit = true;
      if (MODE === "ema" && fastEma < slowEma) exit = true;
      if (MODE === "zscore") {
        const win = closes.slice(-LOOK);
        if (win.length >= 20) {
          const logs = win.map((c) => Math.log(c));
          const m = mean(logs);
          const sd = stddev(logs, m);
          if (sd > 0 && (Math.log(close) - m) / sd >= 0) exit = true;
        }
      }
      if (exit) {
        return [{ side: "sell", symbol: SYM, qty, max_slippage_bps: 500 }];
      }
      return [];
    }

    // ---- entry logic (only when flat) ----
    if (qty > 0n || stopped || state.warmingUp) return [];
    if (closes.length < LOOK + 5) return [];
    if (state.seq > LAST_ENTRY_SEQ) return [];
    if (state.seq - lastExitSeq < COOLDOWN) return [];

    const prev = prevWindow(LOOK);
    if (prev.length < LOOK) return [];
    const prevHigh = highest(prev);
    const spreadBps = ((fastEma - slowEma) / slowEma) * BPS;
    const ret1Bps = open > 0 ? ((close - open) / open) * BPS : 0;
    const retLookBps = ((close - prev[0]) / prev[0]) * BPS;

    let enter = false;
    if (MODE === "donchian") {
      // Trend confirmation, drawn from the stair variants (which required a
      // rising short-term trend and a positive lookback return and won every
      // trade): only take a breakout when the fast EMA is above the slow EMA
      // and the 60-bar return is positive, skipping counter-trend breakouts.
      enter = close >= prevHigh * (1 + BREAK_BPS / BPS) && spreadBps >= 0 && retLookBps > 0;
    } else if (MODE === "volbreak") {
      enter = close >= prevHigh && ret1Bps >= RET_BPS;
    } else if (MODE === "pullback") {
      const dipBps = ((close - fastEma) / fastEma) * BPS;
      enter = fastEma > slowEma && dipBps <= 20 && dipBps >= -PULL_BPS && retLookBps > 50;
    } else if (MODE === "zscore") {
      const win = closes.slice(-LOOK);
      const logs = win.map((c) => Math.log(c));
      const m = mean(logs);
      const sd = stddev(logs, m);
      enter = sd > 0 && (Math.log(close) - m) / sd <= -ZSCORE_K;
    } else if (MODE === "ema") {
      const crossed = prevFast <= prevSlow && fastEma > slowEma;
      enter = crossed && spreadBps >= 0 && retLookBps > 0;
    } else if (MODE === "stair" || MODE === "combo") {
      const n = closes.length;
      let rising = n > STAIR_BARS;
      for (let i = 1; i < STAIR_BARS && rising; i++) {
        if (!(closes[n - i] > closes[n - i - 1])) rising = false;
      }
      const stairOk = rising && retLookBps >= RETLOOK_BPS && spreadBps >= MIN_SPREAD_BPS;
      const donchianOk = close >= prevHigh * (1 + BREAK_BPS / BPS);
      enter = MODE === "stair" ? stairOk : stairOk || donchianOk;
    }
    if (!enter) return [];

    const spend = (state.cash * BigInt(FRAC_BPS)) / BigInt(BPS);
    if (spend < 1000000n) return [];
    return [{ side: "buy", symbol: SYM, notional_quote_units: spend, max_slippage_bps: 250 }];
  },
});
