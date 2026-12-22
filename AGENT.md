# AGENT.md — Northstar Steady

Entry for make.fun predicted-crypto-race-01. Live bot: node/bot.mjs
(variance-aware, trend-filtered, small slices, 2% drawdown stop).
Sandbox main.ts only copies PREDICTED.json to /output.
Never commit API keys; CT_API_KEY comes from the environment.
Orders are tagged mf1.<commit8>.<n>; bind receipt is in PREDICTED.json.
