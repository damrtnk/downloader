// The app never opens pages without Chromium's sandbox. These are the ways the
// sandbox can be turned off that the app can see (checked on Electron 45, Linux;
// NOTES.md, "Sandbox"), and the one switch that allows it on purpose.
const fs = require('node:fs');

// The one explicit switch: only for a throwaway container (a directory's check
// like Glama's, CI), where Chromium's sandbox can't work. Only an agent (--mcp,
// get, list) may use it; the window for people always needs the sandbox.
const CONTAINER_ENV = 'DOWNLOADER_IN_CONTAINER';
const inContainer = (env = process.env) => env[CONTAINER_ENV] === '1';

// Chromium reads a switch with one or two dashes and with or without "=value"
// (`-no-sandbox` and `--no-sandbox=1` turn it off too); names are case-sensitive.
const OFF_SWITCHES = ['no-sandbox', 'disable-seccomp-filter-sandbox'];
const hasArg = (argv, name) => argv.some((a) => new RegExp(`^--?${name}(=|$)`).test(a));

// Why the sandbox is off, or null. Electron turns it off when the variable
// ELECTRON_DISABLE_SANDBOX exists at all, even empty or "0".
function sandboxOff(argv, env, hasSwitch = () => false) {
  for (const name of OFF_SWITCHES) if (hasArg(argv, name) || hasSwitch(name)) return `--${name}`;
  if ('ELECTRON_DISABLE_SANDBOX' in env) return 'ELECTRON_DISABLE_SANDBOX';
  return null;
}

// Linux only, any route: a page process in the sandbox runs under a seccomp
// filter (Seccomp: 2) and in its own PID namespace (two or more NSpid numbers).
// Returns what is missing, or null (also when /proc can't tell).
function processOutsideSandbox(pid) {
  let status;
  try {
    status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  } catch {
    return null;
  }
  const seccomp = status.match(/^Seccomp:\s*(\d+)/m)?.[1];
  const nspid = status.match(/^NSpid:\s*(.*)$/m)?.[1].trim().split(/\s+/);
  if (seccomp === '0') return 'no seccomp filter';
  if (nspid && nspid.length < 2) return 'no PID namespace';
  return null;
}

const CONTAINER_LINE =
  `Downloader runs WITHOUT Chromium's sandbox because ${CONTAINER_ENV}=1 is set. ` +
  'Use it only in a throwaway container (a directory check, CI), never on a computer you use.';

module.exports = { CONTAINER_ENV, inContainer, sandboxOff, processOutsideSandbox, CONTAINER_LINE };
