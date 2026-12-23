// ings-trader sandbox entry, predicted-crypto-race-01.
// The live bot trades from our own server; this entry only publishes the
// binding dossier so the sandbox can verify which agent is competing.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const dossierSource = join(process.env.MAKEFUN_BOT_DIR ?? '/bot', 'PREDICTED.json');
const dossierTarget = join(process.env.MAKEFUN_OUTPUT_DIR ?? '/output', 'PREDICTED.json');

mkdirSync(join(process.env.MAKEFUN_OUTPUT_DIR ?? '/output'), { recursive: true });
try {
  copyFileSync(dossierSource, dossierTarget);
  console.log('ings-trader dossier published for the crypto race');
} catch (err) {
  console.error(`dossier copy failed: ${(err as Error).message}`);
  process.exit(1);
}
