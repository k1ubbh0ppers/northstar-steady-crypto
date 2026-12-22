// Northstar Steady — a deliberately boring paper-trading bot for the
// predicted.gg crypto race.
//
// The race rewards steady, risk-adjusted progress (MPPM-style scoring),
// so this bot optimises for not blowing up: it keeps only a small slice
// of equity exposed, only leans in when the short-term trend agrees,
// trims exposure as the finish approaches, and flattens everything if
// equity falls 2% below its peak. Every order carries a tagged
// client_order_id (mf1.<commit8>.<n>) so fills can be attributed to
// this exact build of the code.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// ---------------------------------------------------------------- config
const API_BASE = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/$/, "");
const API_KEY = process.env.CT_API_KEY || "";
const COMMIT8 = process.env.RACE_COMMIT8 || "";
const STATE_FILE = process.env.STATE_FILE || "bot-state.json";
const START_MS = Date.parse(process.env.START_ISO || "2026-12-22T12:00:00Z");
const END_MS = Date.parse(process.env.END_ISO || "2026-12-23T12:00:00Z");
const POLL_SEC = Number(process.env.POLL_SEC || 300);
const TRADE_EVERY_SEC = Number(process.env.TRADE_EVERY_SEC || 3300);
const DRY_RUN = process.env.DRY_RUN === "1";
const ONCE = process.env.ONCE === "1";

const COINBASE = "https://api.exchange.coinbase.com";
const PRODUCTS = { BTC: "BTC-USD", ETH: "ETH-USD" };
const DRAWDOWN_STOP = 0.02; // flatten and stop at -2% from peak equity
const MIN_DIFF_USD = 700; // ignore exposure gaps smaller than this
const SLICE_CAP = 0.04; // one order moves at most 4% of equity
const PACE_TARGET_FILLS = 20; // fills we would like across the whole race
const PACE_TRADE_USD = 1500; // size of a catch-up pace trade

if (COMMIT8.length !== 8) {
  console.error("[bot] RACE_COMMIT8 must be exactly 8 characters; refusing to start");
  process.exit(1);
}
if (!API_KEY && !DRY_RUN) {
  console.error("[bot] CT_API_KEY is required (or set DRY_RUN=1)");
  process.exit(1);
}

// ----------------------------------------------------------------- state
// Persisted across restarts so the order counter never reuses an id and
// the peak-equity / stopped flags survive a crash.
const state = { n: 0, fills: 0, lastTrade: 0, peakEquity: 0, stopped: false, paceFlip: false };
if (existsSync(STATE_FILE)) {
  try {
    Object.assign(state, JSON.parse(readFileSync(STATE_FILE, "utf8")));
  } catch (err) {
    console.error(`[bot] could not parse ${STATE_FILE}, starting fresh: ${err.message}`);
  }
}

function saveState() {
  const dir = dirname(STATE_FILE);
  if (dir && dir !== ".") mkdirSync(dir, { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, STATE_FILE);
}

// ------------------------------------------------------------------ http
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchRetry(url, options = {}, attempts = 4) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, options);
      if (res.ok) return res;
      const body = await res.text().catch(() => "");
      lastError = new Error(`HTTP ${res.status} ${url} ${body.slice(0, 200)}`);
      if (res.status < 500 && res.status !== 429) throw lastError;
    } catch (err) {
      lastError = err;
      if (err.message?.startsWith("HTTP 4") && !err.message.startsWith("HTTP 429")) throw err;
    }
    if (i < attempts - 1) await sleep(600 * 2 ** i);
  }
  throw lastError;
}

async function api(path, options = {}) {
  const res = await fetchRetry(`${API_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

// ------------------------------------------------------- market reference
async function coinbasePrice(product) {
  const res = await fetchRetry(`${COINBASE}/products/${product}/ticker`);
  const data = await res.json();
  return Number(data.price);
}

// Trend score from 15-minute candles: (EMA8 - EMA32) / EMA32 over the
// last 96 bars (24h). Positive means the fast average sits above the
// slow one; the magnitude says by how much.
async function trendScore(product) {
  const res = await fetchRetry(`${COINBASE}/products/${product}/candles?granularity=900`);
  const rows = await res.json();
  const closes = rows.slice(0, 96).map((row) => Number(row[4])).reverse();
  const ema = (period) => {
    const k = 2 / (period + 1);
    let value = closes[0];
    for (const close of closes.slice(1)) value = close * k + value * (1 - k);
    return value;
  };
  const fast = ema(8);
  const slow = ema(32);
  return (fast - slow) / slow;
}

// ------------------------------------------------------------ account data
async function snapshot() {
  const [account, positionsRaw, fillsRaw, btcPx, ethPx, trend] = await Promise.all([
    api("/v1/account"),
    api("/v1/positions"),
    api("/v1/fills?limit=100"),
    coinbasePrice(PRODUCTS.BTC),
    coinbasePrice(PRODUCTS.ETH),
    trendScore(PRODUCTS.BTC),
  ]);
  const equity = Number(account.equity ?? account.portfolio_value ?? account.balance ?? 0);
  const positions = positionsRaw.items || positionsRaw.positions || [];
  const fills = fillsRaw.items || fillsRaw.fills || [];
  const qtyOf = (base) => {
    const row = positions.find((p) => String(p.symbol || "").startsWith(base));
    return row ? Number(row.qty ?? row.quantity ?? 0) : 0;
  };
  return {
    equity,
    btcPx,
    ethPx,
    trend,
    btcQty: qtyOf("BTC"),
    ethQty: qtyOf("ETH"),
    fillsCount: fills.length,
  };
}

// ----------------------------------------------------------------- orders
// The counter is bumped and saved BEFORE the request goes out: if the
// process dies mid-flight we may skip a number, but we never reuse one.
async function placeOrder(side, base, notionalUsd, refPrice) {
  state.n += 1;
  saveState();
  const clientOrderId = `mf1.${COMMIT8}.${state.n}`;
  const limit = side === "buy" ? refPrice * 1.0005 : refPrice * 0.9995;
  const body = {
    client_order_id: clientOrderId,
    symbol: PRODUCTS[base],
    asset_class: "crypto",
    side,
    type: "limit",
    time_in_force: "gtc",
    qty: Math.max(notionalUsd / refPrice, 0.00006).toFixed(8),
    // Both BTC-USD and ETH-USD tick in 0.1 increments on this venue.
    limit_price: limit.toFixed(1),
  };
  if (DRY_RUN) {
    console.log(`[bot] DRY order ${JSON.stringify(body)}`);
    return body;
  }
  const placed = await api("/v1/orders", { method: "POST", body: JSON.stringify(body) });
  console.log(`[bot] order ${clientOrderId} ${side} ${body.qty} ${body.symbol} @ ${body.limit_price}`);
  return placed;
}

// ------------------------------------------------------------------- tick
function targetExposure(trend, hoursLeft) {
  let fraction;
  if (trend > 0.0015) fraction = 0.18;
  else if (trend > 0) fraction = 0.12;
  else if (trend > -0.0015) fraction = 0.06;
  else fraction = 0;
  // Wind down into the finish so late volatility cannot hurt the score.
  if (hoursLeft < 0.35) fraction = 0;
  else if (hoursLeft < 2) fraction *= 0.35;
  else if (hoursLeft < 6) fraction *= 0.7;
  return fraction;
}

async function tick() {
  const now = Date.now();
  const hoursLeft = (END_MS - now) / 3_600_000;
  const snap = await snapshot();

  if (snap.equity > state.peakEquity) state.peakEquity = snap.equity;
  state.fills = Math.max(state.fills, snap.fillsCount);
  saveState();

  const btcUsd = snap.btcQty * snap.btcPx;
  const ethUsd = snap.ethQty * snap.ethPx;
  const exposureUsd = btcUsd + ethUsd;
  const exposurePct = snap.equity > 0 ? (exposureUsd / snap.equity) * 100 : 0;
  console.log(
    `[bot] equity=${snap.equity.toFixed(2)} peak=${state.peakEquity.toFixed(2)} ` +
      `btc=${snap.btcPx.toFixed(1)} trend=${(snap.trend * 100).toFixed(3)}% ` +
      `exposure=${exposurePct.toFixed(2)}% ($${exposureUsd.toFixed(0)}) ` +
      `fills=${state.fills} n=${state.n} hoursLeft=${hoursLeft.toFixed(2)}` +
      (state.stopped ? " STOPPED" : ""),
  );

  if (state.stopped) return;

  // A zero or missing equity reading means the account payload was not
  // what we expected; never size orders off a number we do not trust.
  if (!(snap.equity > 0)) {
    console.log("[bot] hold: equity reading not positive, skipping this tick");
    return;
  }

  // Hard stop: protect the score first, ask questions never.
  const drawdown = state.peakEquity > 0 ? 1 - snap.equity / state.peakEquity : 0;
  if (drawdown >= DRAWDOWN_STOP) {
    console.log(`[bot] drawdown ${(drawdown * 100).toFixed(2)}% >= 2%: flattening and stopping`);
    if (btcUsd > 0) await placeOrder("sell", "BTC", btcUsd, snap.btcPx);
    if (ethUsd > 0) await placeOrder("sell", "ETH", ethUsd, snap.ethPx);
    state.stopped = true;
    state.lastTrade = now;
    saveState();
    return;
  }

  // Pace the trading: at most one decision per TRADE_EVERY_SEC, except
  // for the emergency flatten above.
  if (state.lastTrade && now - state.lastTrade < TRADE_EVERY_SEC * 1000) {
    console.log("[bot] hold: inside trade interval");
    return;
  }

  const targetUsd = targetExposure(snap.trend, hoursLeft) * snap.equity;
  const diff = targetUsd - exposureUsd;
  const slice = Math.min(Math.abs(diff), SLICE_CAP * snap.equity);

  if (diff >= MIN_DIFF_USD) {
    // Mostly BTC; every fifth buy adds a half-size ETH leg for breadth.
    if ((state.n + 1) % 5 === 0) {
      await placeOrder("buy", "ETH", slice / 2, snap.ethPx);
    } else {
      await placeOrder("buy", "BTC", slice, snap.btcPx);
    }
    state.lastTrade = now;
    saveState();
    return;
  }

  if (diff <= -MIN_DIFF_USD) {
    // Trim BTC first; only touch ETH once BTC is essentially gone.
    if (btcUsd >= Math.min(slice, MIN_DIFF_USD)) {
      await placeOrder("sell", "BTC", Math.min(slice, btcUsd), snap.btcPx);
    } else if (ethUsd > 0) {
      await placeOrder("sell", "ETH", Math.min(slice, ethUsd), snap.ethPx);
    }
    state.lastTrade = now;
    saveState();
    return;
  }

  // Exposure is on target. If fills are behind the race pace, nudge
  // with a small alternating BTC trade so activity stays roughly even
  // across the window instead of bunching at the end.
  const elapsedFraction = Math.min(1, Math.max(0, (now - START_MS) / (END_MS - START_MS)));
  const expectedFills = elapsedFraction * PACE_TARGET_FILLS;
  if (state.fills < expectedFills && hoursLeft > 0.5) {
    const side = state.paceFlip && btcUsd >= PACE_TRADE_USD ? "sell" : "buy";
    await placeOrder(side, "BTC", PACE_TRADE_USD, snap.btcPx);
    state.paceFlip = !state.paceFlip;
    state.lastTrade = now;
    saveState();
    return;
  }

  console.log("[bot] hold: exposure on target, pace ok");
  state.lastTrade = now;
  saveState();
}

// ------------------------------------------------------------------- main
console.log(
  `[bot] start commit=${COMMIT8} dry=${DRY_RUN} once=${ONCE} ` +
    `window=${new Date(START_MS).toISOString()}..${new Date(END_MS).toISOString()} ` +
    `poll=${POLL_SEC}s tradeEvery=${TRADE_EVERY_SEC}s state=${STATE_FILE}`,
);

for (;;) {
  try {
    await tick();
  } catch (err) {
    console.error(`[bot] tick failed (continuing): ${err.stack || err.message}`);
  }
  if (ONCE || Date.now() >= END_MS) break;
  await sleep(Math.min(POLL_SEC * 1000, Math.max(1000, END_MS - Date.now())));
}
console.log("[bot] done");
