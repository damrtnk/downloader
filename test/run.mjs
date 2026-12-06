// npm test: the agent path (MCP) first, then the window path.
import { run as mcp } from './mcp.test.mjs';
import { run as gui } from './gui.test.mjs';
import { run as login } from './login.test.mjs';
import { run as safety } from './safety.test.mjs';
import { BUILT_APP } from './fixtures.mjs';

console.log(`Testing ${BUILT_APP ?? 'the app from the source'}`);

let total = 0;
for (const [name, run] of [['MCP (agent)', mcp], ['Log in (agent + person)', login], ['Safety', safety], ['Window (person)', gui]]) {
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
