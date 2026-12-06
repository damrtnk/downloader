// The address bar's decision, without the app: address or search words.

import assert from 'node:assert/strict';
import { addressOrSearch } from '../src/address.js';

const CASES = [
  ['prehraj to', 'https://duckduckgo.com/?q=prehraj+to'],
  ['nasa launch video', 'https://duckduckgo.com/?q=nasa+launch+video'],
  ['nasa', 'https://duckduckgo.com/?q=nasa'],
  ['what is 2.5 + 3?', 'https://duckduckgo.com/?q=what+is+2.5+%2B+3%3F'],
  ['příliš žluťoučký', 'https://duckduckgo.com/?q=p%C5%99%C3%ADli%C5%A1+%C5%BElu%C5%A5ou%C4%8Dk%C3%BD'],
  ['example.org', 'https://example.org'],
  ['  example.org/videos?id=1  ', 'https://example.org/videos?id=1'],
  ['prehraj.to', 'https://prehraj.to'],
  ['www.example.co.uk:8443/a', 'https://www.example.co.uk:8443/a'],
  ['localhost:8642', 'http://localhost:8642'],
  ['localhost', 'http://localhost'],
  ['127.0.0.1:3000/page', 'http://127.0.0.1:3000/page'],
  ['[::1]:8080', 'http://[::1]:8080'],
  ['https://example.org/a b', 'https://example.org/a b'],
  ['http://127.0.0.1:9/', 'http://127.0.0.1:9/'],
  ['about:blank', 'about:blank'],
  ['file:///tmp/x.html', 'file:///tmp/x.html'],
  ['note: buy milk', 'https://duckduckgo.com/?q=note%3A+buy+milk'],
  ['', null],
];

export async function run() {
  const results = [];
  for (const [input, want] of CASES) {
    assert.equal(addressOrSearch(input), want, `"${input}"`);
    results.push(input);
  }
  console.log(`  ✓ ${CASES.length} inputs decided right (e.g. "prehraj to" → search, "example.org" → https://, "localhost:8642" → http://)`);
  return results.length ? ['address or search'] : [];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(
    () => console.log('Address test passed'),
    (e) => {
      console.error('Address test FAILED:', e.message);
      process.exit(1);
    }
  );
}
