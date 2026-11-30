[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/KaiserHxZ/btc-race-24h-nov30/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/KaiserHxZ/btc-race-24h-nov30/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

# BTC Race 24h — Donchian breakout bot

Entry for [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200) (btc-race-24h-20261130-0200). A deterministic Node 22 bot (`main.ts`, erasable TypeScript, standard library only) that trades cbBTC/USDC on 1-minute bars through the `agent-fun/bars-replay/v1` protocol, using the kit SDK shim byte-copied to `vendor/makefun-bars.ts`.

## Strategy

Donchian-style breakout, long only, one position at a time:

- Enter with 70% of cash when the 1-minute close breaks at least 15 bps above the highest close of the previous 60 bars, confirmed by the trend: the 12-bar EMA above the 48-bar EMA and a positive 60-bar return, so counter-trend breakouts are skipped.
- Exit on any of: +180 bps take-profit, −50 bps stop-loss, a 100 bps trailing stop once in profit, or 240 bars held.
- No new entries in the last 60 bars, a 10-bar cooldown after each exit, and no new entries after a 15% equity drawdown from the peak.
- No clock, no randomness, no network: every decision comes from the bar closes in the batch.

## Measured dev-window numbers

Graded locally with the kit's `grade-local` command on the published 24-hour dev window (1,440 bars):

- Net PnL: **+$13.57 USDC** (after all fees, slippage and impact)
- Trades: **6**
- Max drawdown: **0.75%** (limit 25%)
- Net PnL at 2x fees: **+$11.88 USDC**
- Fees paid: $1.69 USDC

PnL was spread across the window rather than from a single trade: activity in hours 7–10, 13–16 and 19–20 of the dev window. These are dev-window measurements only; the race window is unseen and the result may differ.

## Run

The grader runs `node /bot/main.ts`. There is nothing to install and no configuration.
