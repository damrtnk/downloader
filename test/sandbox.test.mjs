// The app never runs without Chromium's sandbox, by any route it can see
// (src/sandbox.cjs), except with DOWNLOADER_IN_CONTAINER=1 for an agent in a
// throwaway container, which says so on stderr.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { BUILT_APP } from './fixtures.mjs';
import { connect } from './mcp.test.mjs';
import { processTree } from './safety.test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { sandboxOff, processOutsideSandbox, CONTAINER_LINE } = createRequire(import.meta.url)('../src/sandbox.cjs');

// Starts the agent (MCP) with these arguments and environment, stdin closed;
// a refusing app exits by itself.
function start(args, env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'downloader-sandbox-'));
  const env0 = { ...process.env };
  delete env0.ELECTRON_DISABLE_SANDBOX;
  delete env0.DOWNLOADER_IN_CONTAINER;
  const cmd = BUILT_APP ?? path.join(root, 'bin/downloader-mcp');
  const r = spawnSync(cmd, BUILT_APP ? ['--mcp', ...args] : args, {
    input: '',
    timeout: 30000,
    env: { ...env0, DOWNLOADER_PROFILE: path.join(tmp, 'profile'), DOWNLOADER_DIR: path.join(tmp, 'dl'), ...env },
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  return { status: r.status, signal: r.signal, stderr: String(r.stderr) };
}
const lineWith = (text, re) => text.split('\n').find((l) => re.test(l)) ?? '';

export async function run() {
  const results = [];
  const check = (name, fn) => {
    fn();
    results.push(name);
    console.log(`  ✓ ${name}`);
  };

  // The rule without the app.
  const off = (argv, env = {}) => sandboxOff(argv, env);
  check('the rule: --no-sandbox, -no-sandbox, --no-sandbox=1, --disable-seccomp-filter-sandbox and ELECTRON_DISABLE_SANDBOX (even empty or "0") count as off', () => {
    for (const a of ['--no-sandbox', '-no-sandbox', '--no-sandbox=1', '--disable-seccomp-filter-sandbox']) assert.ok(off(['x', a]), a);
    for (const v of ['1', '', '0']) assert.equal(off([], { ELECTRON_DISABLE_SANDBOX: v }), 'ELECTRON_DISABLE_SANDBOX');
  });
  check('...and these do not: --disable-setuid-sandbox, --disable-gpu-sandbox, --NO-SANDBOX, --no_sandbox, --name=--no-sandbox', () => {
    for (const a of ['--disable-setuid-sandbox', '--disable-gpu-sandbox', '--NO-SANDBOX', '--no_sandbox', '--name=--no-sandbox']) assert.equal(off(['x', a]), null, a);
  });

  // The app.
  const env = start([], { ELECTRON_DISABLE_SANDBOX: '1' });
  check(`ELECTRON_DISABLE_SANDBOX=1 alone: refused, exit ${env.status}: "${lineWith(env.stderr, /sandbox/)}"`, () =>
    assert.ok(env.status !== 0 && env.status !== null && /ELECTRON_DISABLE_SANDBOX turns it off/.test(env.stderr))
  );
  for (const a of ['--no-sandbox', '-no-sandbox']) {
    const r = start([a], {});
    check(`${a}: refused, exit ${r.status}: "${lineWith(r.stderr, /sandbox/).slice(0, 90)}..."`, () =>
      assert.ok(r.status !== 0 && r.status !== null && /Install the \.deb instead/.test(r.stderr))
    );
  }
  const seccomp = start(['--disable-seccomp-filter-sandbox'], {});
  check(`--disable-seccomp-filter-sandbox: refused, exit ${seccomp.status}`, () =>
    assert.ok(seccomp.status !== 0 && seccomp.status !== null && /--disable-seccomp-filter-sandbox turns it off/.test(seccomp.stderr))
  );

  // The container switch: the agent starts, answers, and says so on stderr.
  // From the source bin/downloader-mcp turns the sandbox off; a built app needs --no-sandbox.
  const agent = await connect({ DOWNLOADER_IN_CONTAINER: '1' }, BUILT_APP ? ['--no-sandbox'] : [], { log: true });
  try {
    const tools = (await agent.client.listTools()).tools.map((t) => t.name);
    check(`DOWNLOADER_IN_CONTAINER=1: the agent starts and lists ${tools.length} tools`, () => assert.equal(tools.length, 13));
    check(`...and says on stderr: "${CONTAINER_LINE.slice(0, 80)}..."`, () => assert.ok(agent.log.includes(CONTAINER_LINE), agent.log.join('\n')));
    // Honest: its page processes really run without the sandbox (Linux, from the source).
    if (process.platform === 'linux' && !BUILT_APP) {
      await agent.call('open_page', { url: 'about:blank' });
      const read = (pid, f) => {
        try {
          return fs.readFileSync(`/proc/${pid}/${f}`, 'utf8');
        } catch {
          return '';
        }
      };
      const renderers = [...processTree(agent.transport.pid)].filter((p) => / --type=renderer( |$)/.test(read(p, 'cmdline').replaceAll('\0', ' ')));
      // The same reading the app's start-up check (sandboxHolds in main.js) refuses on.
      const gaps = renderers.map(processOutsideSandbox);
      check(`...and its page processes really run outside the sandbox (${renderers.length}: ${[...new Set(gaps)].join(', ')})`, () =>
        assert.ok(renderers.length > 0 && gaps.every(Boolean))
      );
    }
  } finally {
    await agent.client.close();
    fs.rmSync(agent.tmp, { recursive: true, force: true });
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    (r) => console.log(`Sandbox test: ${r.length} checks passed`),
    (e) => {
      console.error('Sandbox test FAILED:', e.message);
      process.exit(1);
    }
  );
}
