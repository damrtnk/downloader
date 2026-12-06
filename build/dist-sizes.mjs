// Prints the installers in dist/ and their sizes (the end of `npm run dist`).
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'dist');
const files = fs.readdirSync(dir).filter((f) => /^downloader-.*\.(AppImage|deb|exe|dmg)$/.test(f));
if (!files.length) {
  console.error('No installers in dist/');
  process.exit(1);
}
for (const f of files.sort()) console.log(`dist/${f}  ${(fs.statSync(path.join(dir, f)).size / 1048576).toFixed(1)} MB`);
