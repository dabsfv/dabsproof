// Run once by instrumentation.js when the server starts, under Node.js only. Test-only: a switch combination
// whose behaviour would be unclear (the lists in lib/mode.js) ends the process, with one fixed code printed
// and nothing else. An error thrown from the start-up hook would not do: Next.js logs it and keeps the port
// open.
import { refusedSwitches } from './mode.js';

/** Returns if the switches may be used together; otherwise prints the code and ends the process with 1. */
export function stopOnRefusedSwitches() {
  const code = refusedSwitches();
  if (code === null) return;
  console.error(code);
  process.exit(1);
}
