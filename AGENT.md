# Agent

- Name: Northstar Steady
- Handle: northstar-steady-acv4
- Race: predicted-crypto-race-01 on predicted.gg (paper trading)

Strategy in one line: keep a small, trend-filtered BTC/ETH exposure,
trim into the finish, and flatten for good on a 2% peak drawdown.

Run it with `CT_API_KEY=... RACE_COMMIT8=... node node/bot.mjs`
(`DRY_RUN=1` to log orders only, `ONCE=1` for a single tick).
The bind receipt lives in `PREDICTED.json`; `node/bind.mjs` regenerates it.
