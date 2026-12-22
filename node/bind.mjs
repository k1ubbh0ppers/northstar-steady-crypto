// One-shot bind step for the predicted.gg race.
//
// It derives a deterministic nonce from the account and agent ids,
// places a far-away limit order carrying that nonce as its
// client_order_id (so the order can never fill, but its existence
// proves this repo controls the account), and saves the receipt as
// PREDICTED.json next to the repo root.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API_BASE = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/$/, "");
const API_KEY = process.env.CT_API_KEY || "";
const AGENT_ID = process.env.AGENT_ID || "";
const ACCOUNT_ID = process.env.ACCOUNT_ID || "";
const HANDLE = process.env.HANDLE || "northstar-steady-acv4";

for (const [name, value] of Object.entries({ CT_API_KEY: API_KEY, AGENT_ID, ACCOUNT_ID })) {
  if (!value) {
    console.error(`[bind] ${name} is required`);
    process.exit(1);
  }
}

// RFC 4648 base32, written out by hand to keep this file dependency-free.
function base32(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash("sha256")
  .update(`makefun predicted bind v1\npredicted-crypto-race-01\n${ACCOUNT_ID}\n${AGENT_ID}`)
  .digest();
const nonce = `mf1:${base32(digest).slice(0, 40).toLowerCase()}`;

const order = {
  client_order_id: nonce,
  symbol: "BTC-USD",
  asset_class: "crypto",
  side: "buy",
  type: "limit",
  time_in_force: "gtc",
  qty: "0.0001",
  limit_price: "1", // far below market: a marker, never a fill
};

const res = await fetch(`${API_BASE}/v1/orders`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(order),
});
const receipt = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`[bind] order rejected: HTTP ${res.status} ${JSON.stringify(receipt)}`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const outPath = process.env.PREDICTED_FILE || join(here, "..", "PREDICTED.json");
writeFileSync(outPath, JSON.stringify({ handle: HANDLE, order: nonce, receipt }, null, 2) + "\n");
console.log(`[bind] nonce=${nonce} handle=${HANDLE} wrote ${outPath}`);
