// npm test: the agent path (MCP) first, then the window path.
import { run as mcp } from './mcp.test.mjs';
import { run as gui } from './gui.test.mjs';

let total = 0;
for (const [name, run] of [['MCP (agent)', mcp], ['Window (person)', gui]]) {
  console.log(`\n${name}`);
  try {
    total += (await run()).length;
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    process.exit(1);
  }
}
console.log(`\nAll ${total} checks passed.`);
process.exit(0);
