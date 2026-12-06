// The window's bookmarks: a list of { url, title } kept in one JSON file in the
// window's profile folder. Only http and https pages can be saved or opened.

import fs from 'node:fs';
import path from 'node:path';

export const isWebUrl = (u) => {
  try {
    return ['http:', 'https:'].includes(new URL(u).protocol);
  } catch {
    return false;
  }
};

export class Bookmarks {
  constructor(file) {
    this.file = file;
    this.list = [];
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(data)) this.list = data.filter((b) => b && isWebUrl(b.url)).map((b) => ({ url: b.url, title: String(b.title || b.url) }));
    } catch {
      // No file yet, or a broken one: start empty (the broken file is replaced on the next save).
    }
  }

  has(url) {
    return this.list.some((b) => b.url === url);
  }

  // Saves the page, or removes it if it is saved already. Returns true if it is saved now.
  toggle(url, title) {
    if (!isWebUrl(url)) return false;
    if (this.has(url)) {
      this.remove(url);
      return false;
    }
    this.list.push({ url, title: String(title || url).slice(0, 300) });
    this.save();
    return true;
  }

  remove(url) {
    const before = this.list.length;
    this.list = this.list.filter((b) => b.url !== url);
    if (this.list.length !== before) this.save();
  }

  // Written to a temporary file first, then renamed over the old one, so a crash
  // never leaves half a file.
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.list, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
