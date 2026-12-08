// The entry of the unpaid-only command, and its only place that prints. A good run goes to stdout, and
// anything else to stderr. See site-cli.ts.
import { siteCli } from './site-cli.js';

// Node would print an unexpected error, with its text and file paths, and exit with 1.
process.on('uncaughtException', () => process.exit(2));

const { exitCode, lines } = await siteCli(process.argv.slice(2));
(exitCode === 0 ? process.stdout : process.stderr).write(`${lines.join('\n')}\n`);
process.exitCode = exitCode;
