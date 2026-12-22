// Entry point for the race bundle: publish the bind receipt where the
// harness expects it. The trading loop itself lives in node/bot.mjs and
// runs separately; this file only moves the proof-of-bind document.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mounted = "/bot/PREDICTED.json";

const source = existsSync(mounted) ? mounted : join(here, "PREDICTED.json");
const targetDir = existsSync("/bot") ? "/output" : join(here, "output");
const target = join(targetDir, "PREDICTED.json");

mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);
console.log(`[main] PREDICTED.json copied: ${source} -> ${target}`);
