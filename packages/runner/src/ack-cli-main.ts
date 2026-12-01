// The process wrapper for ack-cli.ts, built as dist/ack-cli.js. It reads only the command line and
// the repo folder (found from this file's own place, so the folder given can be kept out of it), and
// writes only what runAck returns. No environment, no network, no key.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runAck } from './ack-cli.js';

const repoRoot = (() => {
  try {
    return realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
  } catch {
    return '';
  }
})();
const result = runAck(process.argv.slice(2), { repoRoot, clock: () => Math.floor(Date.now() / 1000) });
if (result.stdout !== '') process.stdout.write(result.stdout);
if (result.stderr !== '') process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
