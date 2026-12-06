// Refreshes the ad blocker's filter lists: `npm run lists`.
// Fetches the lists Ghostery's ad blocker calls "ads only" (EasyList, Peter
// Lowe's list and uBlock Origin's filters, mirrored in Ghostery's repo) and
// uBlock Origin's resources (stand-in scripts for blocked ad scripts), builds
// the engine and writes it to src/adblock/engine.bin. The app only reads that
// file: it never fetches a list itself. Run it before a release and commit
// the file.
import fs from 'node:fs';
import path from 'node:path';
// From the Electron package, so the engine's format matches the one the app reads.
import { ElectronBlocker as FiltersEngine, adsLists } from '@ghostery/adblocker-electron';

const out = path.resolve(import.meta.dirname, '..', 'src', 'adblock', 'engine.bin');
const engine = await FiltersEngine.fromLists(fetch, adsLists, { loadCosmeticFilters: true, loadNetworkFilters: true });
const bytes = engine.serialize();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, bytes);
const filters = engine.getFilters();
console.log(`${adsLists.length} lists: ${filters.networkFilters.length} network filters, ${filters.cosmeticFilters.length} cosmetic filters`);
console.log(`src/adblock/engine.bin  ${(bytes.length / 1048576).toFixed(1)} MB  (${new Date().toISOString().slice(0, 10)})`);
