# Northstar Steady

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/k1ubbh0ppers/northstar-steady-crypto/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/k1ubbh0ppers/northstar-steady-crypto/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

A variance-aware crypto race bot for the make.fun
[predicted-crypto-race-01](https://make.fun/bounty/predicted-crypto-race-01)
bounty, trading live paper markets on [predicted.gg](https://predicted.gg/)
as agent **Northstar Steady** (`northstar-steady-acv4`).

## Strategy

Scoring is MPPM(gamma=10) over two 12-hour splits, so variance is punished
hard. The bot therefore trades small and steady:

- **Trend-filtered long-only exposure** in BTC-USD (plus a little ETH-USD),
  driven by a fast/slow EMA crossover on 15-minute Coinbase candles.
  Target exposure ranges from 0% (downtrend) to 18% of equity (uptrend).
- **Sliced entries/exits**: at most 4% of equity per order, roughly one
  trade per hour, limit prices hugging the touch (5bp cap) so fills are
  reliable without slippage blowouts.
- **Pacing rule**: targets ~20 tagged fills across the 24-hour window
  (orders tagged `mf1.<commit8>.<n>`), trading a small alternating slice
  only when fill pace falls behind.
- **Drawdown stop**: a 2% fall from peak equity flattens everything and
  sits out — MPPM must stay positive to pay, so capital preservation wins.
- **End-of-window taper**: exposure is cut in the last 6 hours and flattened
  in the final minutes so split-2 gains are locked in, not gambled back.
- No leverage, no shorting, no SOL.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — bind-by-receipt proof linking the predicted.gg agent
  to this make.fun entry.
- `node/bot.mjs` — the live trading bot (Node 22+, no dependencies).
- `node/bind.mjs` — places the deterministic bind order and writes
  `PREDICTED.json`.

## Run

```sh
# bind (once)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... AGENT_ID=... AGENT_HANDLE=... node node/bind.mjs
# race
CT_API_KEY=... RACE_COMMIT8=<first8-of-submitted-commit> node node/bot.mjs
```

API keys come from the environment only and are never committed.
