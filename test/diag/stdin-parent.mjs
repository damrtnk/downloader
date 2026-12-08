// Throwaway (task 2.4): starts Electron with stdin as a pipe (as an MCP client does) per mode.
import { spawn } from 'node:child_process';
import path from 'node:path';
const electron = path.resolve('node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
for (const mode of ['stdin', 'stream', 'net']) {
  await new Promise((resolve) => {
    const p = spawn(electron, [path.resolve('test/diag/stdin-child.cjs'), `--mode=${mode}`], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => process.stdout.write(String(d).split('\n').filter((l) => l.startsWith('[child')).map((l) => l + '\n').join('')));
    const t0 = Date.now();
    setTimeout(() => p.stdin.write('hello 1\n'), 2000);
    setTimeout(() => p.stdin.write('hello 2\n'), 4000);
    setTimeout(() => p.stdin.end(), 6000);
    p.on('exit', (code) => {
      console.log(`[parent ${mode}] exit ${code} after ${Date.now() - t0} ms; stdout: ${JSON.stringify(out)}`);
      resolve();
    });
  });
}
