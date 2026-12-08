// The AppImage's stable command for agents: a small shell script at
// ~/.local/share/downloader/downloader ($XDG_DATA_HOME respected) that runs the
// AppImage recorded in it. An agent's line points at the script, so renaming,
// moving or downloading the AppImage again (a browser saves it as
// "downloader-linux-x64(1).AppImage") doesn't break the agent.
//
// Each start of an AppImage (window, --mcp, get/list) rewrites the script when
// it is missing, when the AppImage it records is gone, or when this copy's
// version is the same or newer; an older copy started later leaves it alone.
// When the recorded AppImage is gone, the script looks for the newest
// downloader-linux-x64*.AppImage in that folder, the download folders,
// ~/Applications and ~, and runs it (which then records itself).
//
// DOWNLOADER_LAUNCHER: the script's path (the tests set it, so they never touch
// the real one). DOWNLOADER_LAUNCHER_VERSION: the version this copy records and
// compares as (tests only: there is one build to test).
// No Electron here, so it is tested without the app.

const fs = require('node:fs');
const path = require('node:path');

const RELEASES = 'https://github.com/damrtnk/downloader/releases/latest';
const PATTERN = 'downloader-linux-x64*.AppImage';

function launcherPath(env = process.env) {
  if (env.DOWNLOADER_LAUNCHER) return path.resolve(env.DOWNLOADER_LAUNCHER);
  const data = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(env.HOME || require('node:os').homedir(), '.local', 'share');
  return path.join(data, 'downloader', 'downloader');
}

// This process runs from an AppImage: the path of its file, else null.
function runningAppImage(env = process.env, execPath = process.execPath) {
  if (process.platform !== 'linux' || !env.APPIMAGE || !env.APPDIR) return null;
  return execPath.startsWith(path.resolve(env.APPDIR) + path.sep) ? path.resolve(env.APPIMAGE) : null;
}

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function script(appimage, version) {
  return `#!/bin/sh
# Runs the downloader AppImage, wherever it is now. Written by the app each time
# an AppImage of it starts (the same or a newer version than below); safe to delete.
# version=${version}
# appimage=${appimage}
APP=${sh(appimage)}
if [ ! -f "$APP" ]; then
  # Gone (renamed, moved or downloaded again): the newest one in these folders.
  DL=$(xdg-user-dir DOWNLOAD 2>/dev/null)
  [ "$DL" = "$HOME" ] && DL=
  FOUND=
  for d in "$(dirname "$APP")" "$DL" "$HOME/Downloads" "$HOME/Applications" "$HOME"; do
    [ -n "$d" ] || continue
    for f in "$d"/${PATTERN}; do
      [ -f "$f" ] || continue
      if [ -z "$FOUND" ] || [ "$f" -nt "$FOUND" ]; then FOUND=$f; fi
    done
  done
  if [ -z "$FOUND" ]; then
    echo "downloader: $APP is gone and no ${PATTERN} was found in $(dirname "$APP")\${DL:+, $DL}, ~/Downloads, ~/Applications or ~. Download it again: ${RELEASES}" >&2
    exit 1
  fi
  echo "downloader: $APP is gone; using $FOUND" >&2
  APP=$FOUND
fi
[ -x "$APP" ] || chmod +x "$APP" 2>/dev/null
exec "$APP" "$@"
`;
}

// What a launcher records: { appimage, version }, or null.
function readRecord(text) {
  const version = /^# version=(.*)$/m.exec(text)?.[1];
  const appimage = /^# appimage=(.*)$/m.exec(text)?.[1];
  return version && appimage ? { appimage, version } : null;
}

// -1, 0 or 1, by the numbers of x.y.z (anything after a "-" is ignored).
function compareVersions(a, b) {
  const nums = (v) => String(v).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const [x, y] = [nums(a), nums(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Why this copy takes the launcher over, or null when it leaves it alone.
function takeOver(record, version, exists = fs.existsSync) {
  if (!record) return 'missing';
  if (!exists(record.appimage)) return 'recorded AppImage gone';
  if (compareVersions(version, record.version) >= 0) return 'same or newer version';
  return null;
}

// Writes the launcher if this copy should own it. Returns what it did; never throws.
function ensure({ appimage, version, file = launcherPath(), log = () => {} }) {
  try {
    let text = null;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {}
    const why = takeOver(text && readRecord(text), version);
    if (!why) return { file, wrote: false };
    const next = script(appimage, version);
    if (next === text) return { file, wrote: false };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, next, { mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, file);
    return { file, wrote: why };
  } catch (e) {
    log(`[launcher] not written (${file}): ${e.message}`);
    return { file, wrote: false, error: e.message };
  }
}

// At start: an AppImage records itself. Returns ensure's answer, or null.
function atStart(version) {
  const appimage = runningAppImage();
  if (!appimage) return null;
  const log = (line) => process.env.DOWNLOADER_DEBUG && console.error(line);
  return ensure({ appimage, version: process.env.DOWNLOADER_LAUNCHER_VERSION || version, log });
}

// The command an agent's line uses for this AppImage: the launcher when it is
// there, else the AppImage's own file. null when not an AppImage.
function agentCommandFor(env = process.env) {
  const appimage = runningAppImage(env);
  if (!appimage) return null;
  const file = launcherPath(env);
  return fs.existsSync(file) ? file : appimage;
}

module.exports = { launcherPath, runningAppImage, script, readRecord, compareVersions, takeOver, ensure, atStart, agentCommandFor, PATTERN, RELEASES };
