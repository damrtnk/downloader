// npm test: the address bar's decision and the offers rules, the agent path (MCP), then the sandbox's refusals and the container switch, then the window path, then YouTube's stand-in, then the ad blocker, its pop-up blocking and its page scripts, then Settings, then the video cards, then History, then pause, resume and cancel, then the command line and the agent card, then the AppImage's launcher for agents, then the check for a new version.
import { run as address } from './address.test.mjs';
import { run as offers } from './offers.test.mjs';
import { run as posts } from './posts.test.mjs';
import { run as mcp } from './mcp.test.mjs';
import { run as gui } from './gui.test.mjs';
import { run as nav } from './nav.test.mjs';
import { run as tabs } from './tabs.test.mjs';
import { run as login } from './login.test.mjs';
import { run as safety } from './safety.test.mjs';
import { run as sandbox } from './sandbox.test.mjs';
import { run as youtube } from './youtube.test.mjs';
import { run as adblock } from './adblock.test.mjs';
import { run as popups } from './popups.test.mjs';
import { run as scriptlets } from './scriptlets.test.mjs';
import { run as settings } from './settings.test.mjs';
import { run as cards } from './cards.test.mjs';
import { run as history } from './history.test.mjs';
import { run as control } from './control.test.mjs';
import { run as cli } from './cli.test.mjs';
import { run as update } from './update.test.mjs';
import { run as launcher } from './launcher.test.mjs';
import { BUILT_APP } from './fixtures.mjs';

console.log(`Testing ${BUILT_APP ?? 'the app from the source'}`);

let total = 0;
for (const [name, run] of [['Address bar (no app)', address], ['Ads, labels, HLS variants and signed parts (no app)', offers], ["A profile's posts (no app)", posts], ['MCP (agent)', mcp], ['Log in (agent + person)', login], ['Safety', safety], ['Sandbox: every way to turn it off is refused; the container switch', sandbox], ['Window (person)', gui], ['Window: back, forward, bookmarks', nav], ['Window: tabs, several downloads', tabs], ['YouTube, stand-in (reader, agent + window)', youtube], ['Ad blocker (agent + window)', adblock], ['Pop-ups and pop-unders (decision, agent + window)', popups], ['Ad blocker scriptlets: early, once, errors caught (agent + window)', scriptlets], ['Settings and appearance (window + agent)', settings], ['Video cards, rename, bottom bar (window + agent)', cards], ['History: downloads, pages, searches, suggestions (window + agent)', history], ['Pause, resume, cancel and retry (agent + window, YouTube stand-in)', control], ['Agent first: each agent\'s line, the command line, one-call download, the Settings card', cli], ['The AppImage\'s launcher for agents: renamed, moved, downloaded again (the real AppImage under test:dist)', launcher], ['A new version: the note, close, the switch; the agent and the command line never ask', update]]) {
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
