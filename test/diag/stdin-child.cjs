// Throwaway (task 2.4): how Electron's main process on Windows can read a stdin pipe.
const fs = require('node:fs');
const { app } = require('electron');
const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice(7);
const log = (...a) => process.stderr.write(`[child ${mode}] ${a.join(' ')}\n`);
let st;
try { st = fs.fstatSync(0); } catch (e) { st = e.message; }
log('isatty', require('node:tty').isatty(0), 'fstat', typeof st === 'string' ? st : JSON.stringify({ fifo: st.isFIFO(), file: st.isFile(), chr: st.isCharacterDevice(), sock: st.isSocket(), size: st.size }));
app.whenReady().then(() => {
  log('ready');
  if (mode === 'stdin') {
    log('stdin', process.stdin.constructor.name, process.stdin._handle?.constructor?.name);
    process.stdin.on('data', (d) => { log('data', JSON.stringify(String(d))); process.stdout.write(`echo ${d}`); });
    process.stdin.on('end', () => { log('end'); app.quit(); });
    process.stdin.on('error', (e) => log('error', e.message));
  } else if (mode === 'stream') {
    const s = fs.createReadStream(null, { fd: 0, autoClose: false });
    s.on('data', (d) => { log('data', JSON.stringify(String(d))); process.stdout.write(`echo ${d}`); });
    s.on('end', () => { log('end'); app.quit(); });
    s.on('error', (e) => { log('error', e.message); app.quit(); });
  } else if (mode === 'net') {
    const net = require('node:net');
    const s = new net.Socket({ fd: 0, readable: true, writable: false });
    s.on('data', (d) => { log('data', JSON.stringify(String(d))); process.stdout.write(`echo ${d}`); });
    s.on('end', () => { log('end'); app.quit(); });
    s.on('error', (e) => { log('error', e.message); app.quit(); });
  }
  setTimeout(() => { log('timeout'); app.quit(); }, 15000);
});
