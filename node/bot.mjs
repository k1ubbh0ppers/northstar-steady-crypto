// Northstar Steady — variance-aware crypto race bot for predicted.gg.
//
// Scoring is MPPM(gamma=10): variance is punished hard, so this bot trades
// like a pension fund, not a casino. Small slices, trend-filtered long-only
// exposure in BTC (plus a little ETH), hard drawdown stop, and a pacing
// rule that guarantees enough tagged fills without churn for its own sake.
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required, first 8 of submitted
// commit), STATE_FILE, END_ISO, POLL_SEC, TRADE_EVERY_SEC, DRY_RUN=1.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').slice(0, 8);
const STATE_FILE = process.env.STATE_FILE || new URL('./bot-state.json', import.meta.url).pathname;
const END = Date.parse(process.env.END_ISO || '2026-12-23T12:00:00Z');
const START = Date.parse(process.env.START_ISO || '2026-12-22T12:00:00Z');
const POLL_SEC = Number(process.env.POLL_SEC || 300);
const TRADE_EVERY_SEC = Number(process.env.TRADE_EVERY_SEC || 3300); // ~55 min
const DRY = process.env.DRY_RUN === '1';
if (!KEY || COMMIT8.length !== 8) { console.error('CT_API_KEY and RACE_COMMIT8 required'); process.exit(1); }

const log = (...a) => console.log(new Date().toISOString(), ...a);
let state = { n: 0, fills: 0, lastTrade: 0, peakEquity: 0, stopped: false, paceFlip: false };
if (existsSync(STATE_FILE)) { try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {} }
const save = () => { try { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); } catch (e) { log('state save failed', e.message); } };

async function fetchRetry(url, opts = {}, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, opts); } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function api(path, opts = {}) {
  const res = await fetchRetry(API + path, {
    ...opts,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${String(text).slice(0, 300)}`);
  return body;
}

// Public reference prices + candles from Coinbase Exchange (no key needed).
async function refPrice(product) {
  const r = await fetchRetry(`https://api.exchange.coinbase.com/products/${product}/ticker`);
  if (!r.ok) throw new Error(`coinbase ticker ${product} ${r.status}`);
  const j = await r.json();
  return Number(j.price);
}
async function emaTrend(product) {
  // 15-minute candles, newest first: [time, low, high, open, close, volume]
  const r = await fetchRetry(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=900`);
  if (!r.ok) throw new Error(`coinbase candles ${product} ${r.status}`);
  const rows = (await r.json()).slice(0, 96).reverse();
  const closes = rows.map((c) => Number(c[4])).filter((x) => x > 0);
  const ema = (xs, span) => { const k = 2 / (span + 1); let e = xs[0]; for (const x of xs.slice(1)) e = x * k + e * (1 - k); return e; };
  const fast = ema(closes, 8), slow = ema(closes, 32);
  const last = closes[closes.length - 1];
  return { last, fast, slow, score: (fast - slow) / slow }; // >0 uptrend
}

function positionQty(positions, symbol) {
  const items = positions.items || positions.positions || [];
  const p = items.find((x) => x.symbol === symbol);
  return p ? Number(p.qty ?? p.quantity ?? p.net_qty ?? 0) : 0;
}

async function placeOrder({ symbol, side, notional, ref }) {
  state.n += 1; save();
  const clientOrderId = `mf1.${COMMIT8}.${state.n}`;
  // Limit hugging the touch: cross slightly so it fills, cap slippage at 5bp.
  const limit = side === 'buy' ? ref * 1.0005 : ref * 0.9995;
  const qty = Math.max(notional / ref, 0.00006);
  const order = {
    client_order_id: clientOrderId, symbol, asset_class: 'crypto', side,
    type: 'limit', time_in_force: 'gtc',
    qty: qty.toFixed(8), limit_price: limit.toFixed(2),
  };
  log('ORDER', JSON.stringify(order));
  if (DRY) return { dry: true };
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(order) });
  log('ACCEPTED', JSON.stringify(accepted).slice(0, 400));
  state.lastTrade = Date.now(); save();
  return accepted;
}

async function tick() {
  const now = Date.now();
  const account = await api('/v1/account');
  const positions = await api('/v1/positions');
  const equity = Number(account.equity);
  state.peakEquity = Math.max(state.peakEquity, equity);
  const btc = await emaTrend('BTC-USD');
  const ethPrice = await refPrice('ETH-USD');
  const btcQty = positionQty(positions, 'BTC-USD');
  const ethQty = positionQty(positions, 'ETH-USD');
  const exposure = btcQty * btc.last + ethQty * ethPrice;
  const hoursLeft = (END - now) / 3600000;
  const elapsedFrac = Math.min(1, Math.max(0, (now - START) / (END - START)));
  log(`equity=${equity.toFixed(2)} peak=${state.peakEquity.toFixed(2)} btc=${btc.last.toFixed(2)} trend=${(btc.score * 100).toFixed(3)}% exposure=${exposure.toFixed(2)} fills=${state.fills} n=${state.n} hoursLeft=${hoursLeft.toFixed(2)}`);

  // Hard stop: 2% drawdown from peak -> flatten and sit out. MPPM>0 or nothing.
  const drawdown = state.peakEquity > 0 ? (state.peakEquity - equity) / state.peakEquity : 0;
  if (!state.stopped && drawdown >= 0.02) {
    log('DRAWDOWN STOP', drawdown);
    state.stopped = true; save();
    if (btcQty > 0.00006) await placeOrder({ symbol: 'BTC-USD', side: 'sell', notional: btcQty * btc.last, ref: btc.last });
    if (ethQty > 0.001) await placeOrder({ symbol: 'ETH-USD', side: 'sell', notional: ethQty * ethPrice, ref: ethPrice });
    return;
  }
  if (state.stopped) return;

  // Target exposure fraction of equity by trend strength, tapered near the end
  // so split-2 gains get locked in instead of gambled back.
  let targetFrac = btc.score > 0.0015 ? 0.18 : btc.score > 0 ? 0.12 : btc.score > -0.0015 ? 0.06 : 0.0;
  if (hoursLeft < 0.35) targetFrac = 0;
  else if (hoursLeft < 2) targetFrac *= 0.35;
  else if (hoursLeft < 6) targetFrac *= 0.7;
  const target = equity * targetFrac;
  const diff = target - exposure;

  const due = now - state.lastTrade >= TRADE_EVERY_SEC * 1000;
  // Pacing: aim ~20 fills over the window; if behind pace, trade a small slice
  // even when already at target (alternate trim/add so exposure stays put).
  const expectedFills = elapsedFrac * 20;
  const behindPace = state.fills < expectedFills - 1 && hoursLeft > 0.5;

  if (!due && Math.abs(diff) < equity * 0.08) return;

  const sliceCap = equity * 0.04; // max 4% of equity per slice
  if (Math.abs(diff) >= 700) {
    const notional = Math.min(Math.abs(diff), sliceCap);
    if (diff > 0) {
      // 80% BTC / 20% ETH on the way in, one leg per tick to spread fills.
      if (state.n % 5 === 4) await placeOrder({ symbol: 'ETH-USD', side: 'buy', notional: notional * 0.5, ref: ethPrice });
      else await placeOrder({ symbol: 'BTC-USD', side: 'buy', notional, ref: btc.last });
    } else if (btcQty * btc.last > 700) {
      await placeOrder({ symbol: 'BTC-USD', side: 'sell', notional: Math.min(notional, btcQty * btc.last), ref: btc.last });
    } else if (ethQty * ethPrice > 300) {
      await placeOrder({ symbol: 'ETH-USD', side: 'sell', notional: Math.min(notional, ethQty * ethPrice), ref: ethPrice });
    }
  } else if (behindPace) {
    state.paceFlip = !state.paceFlip; save();
    const notional = Math.min(1500, sliceCap);
    if (state.paceFlip || btcQty * btc.last < notional * 1.2) {
      await placeOrder({ symbol: 'BTC-USD', side: 'buy', notional, ref: btc.last });
    } else {
      await placeOrder({ symbol: 'BTC-USD', side: 'sell', notional, ref: btc.last });
    }
  } else {
    log('hold: at target, pace ok');
    state.lastTrade = now; save(); // re-check next trade window
  }

  // Refresh fill count from the venue (tagged orders only matter, count all ours).
  try {
    const fills = await api('/v1/fills?limit=100');
    const items = fills.items || fills.fills || [];
    state.fills = items.length;
    save();
    log('fills now', state.fills);
  } catch (e) { log('fills check failed', e.message); }
}

log(`Northstar Steady starting commit8=${COMMIT8} dry=${DRY} end=${new Date(END).toISOString()}`);
while (Date.now() < END) {
  try { await tick(); } catch (e) { log('tick error', e.message, e.cause?.message || e.cause?.code || ''); }
  if (process.env.ONCE === '1') break;
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}
log('race window over, bot exiting. final state', JSON.stringify(state));
