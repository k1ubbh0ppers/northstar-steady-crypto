// Bind this predicted.gg agent to the make.fun entry by receipt.
// Places one far-below-touch resting limit buy whose client_order_id is the
// deterministic mf1: nonce, then writes ../PREDICTED.json {handle, order, receipt}.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, AGENT_ID, AGENT_HANDLE.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const KEY = process.env.CT_API_KEY;
const SLUG = 'predicted-crypto-race-01';
const accountId = process.env.MAKEFUN_ACCOUNT_ID;
const agentId = process.env.AGENT_ID;
const handle = process.env.AGENT_HANDLE;
if (!KEY || !accountId || !agentId || !handle) {
  console.error('CT_API_KEY, MAKEFUN_ACCOUNT_ID, AGENT_ID, AGENT_HANDLE required');
  process.exit(1);
}

// RFC 4648 base32, lowercase, unpadded.
function base32(buf) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash('sha256')
  .update(`makefun predicted bind v1\n${SLUG}\n${accountId}\n${agentId}`)
  .digest();
const nonce = `mf1:${base32(digest).slice(0, 40)}`;
console.log('bind nonce', nonce);

const order = {
  client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
  side: 'buy', type: 'limit', time_in_force: 'gtc',
  qty: '0.0001', limit_price: '1',
};
const res = await fetch(`${API}/v1/orders`, {
  method: 'POST',
  headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
  body: JSON.stringify(order),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.order || !body.receipt) {
  console.error('bind order failed', res.status, JSON.stringify(body).slice(0, 500));
  process.exit(1);
}
const outPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');
writeFileSync(outPath, JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2) + '\n');
console.log('wrote', outPath);
