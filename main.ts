// Northstar Steady — sandbox entrypoint (Node 22, standard library only).
// The live bot runs on our own infrastructure (node/bot.mjs); this sandbox
// program only hands the bind receipt to the grader.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
  console.log('PREDICTED.json copied to output');
} catch (err) {
  console.error(`PREDICTED.json copy failed from ${botDir}: ${(err as Error).message}`);
  process.exit(1);
}
