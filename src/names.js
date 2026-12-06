// File names and folders for downloads: a name any file system takes, and a
// folder an agent names, kept to places it clearly asked for.

import os from 'node:os';
import path from 'node:path';

// Windows refuses these names, with or without an extension ("CON", "con.mp4").
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
// Most file systems take 255 bytes per name; room is left for " (2)", a quality
// (" 1080p"), the extension and YouTube's ".parts" folder next to the file.
const MAX_BYTES = 200;
const MAX_CHARS = 120;

// A name that Linux, macOS and Windows all take: no / \ : * ? " < > | or
// control characters, no leading dot (a hidden file, or ".."), no trailing dot
// or space (Windows drops them), not a reserved Windows name, not too long.
export function safeName(name, fallback = 'video') {
  let s = String(name ?? '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = trimEnds(cut(s));
  if (RESERVED.test(s)) s = `_${s}`;
  return s || fallback;
}

// A page title for a default file name: the links in it go ("... Clinton
// http://cnn.it/2dVb4Lm | By CNN" -> "... Clinton | By CNN"), also without
// "http" ("cnn.it/2dVb4Lm", "www.cnn.com"), with what a cut-off link leaves
// at the end ("http", "https:", "www."), brackets left empty and separators
// left dangling at either end.
export function withoutLinks(title) {
  return String(title ?? '')
    .replace(/\b(?:https?|ftp):\/\/[^\s<>"'()[\]{}]*/gi, ' ')
    .replace(/\bwww\.[^\s<>"'()[\]{}]*/gi, ' ')
    .replace(/(^|\s)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/[^\s<>"'()[\]{}]*/gi, ' ')
    .replace(/(?:\s|^)(?:https?|ftp|www)[:./]*(?=\s*$)/i, ' ')
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}|<\s*>/g, ' ')
    .replace(/([([{])\s+/g, '$1')
    .replace(/\s+([)\]}])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|:·•,;/]+|[\s\-–—|:·•,;/]+$/g, '')
    .replace(/\s+([|·•])\s+(?:[|·•]\s+)+/g, ' $1 ');
}

const trimEnds = (s) => s.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');

// At most MAX_CHARS characters and MAX_BYTES bytes of UTF-8, never splitting a character.
function cut(s) {
  let out = '';
  let bytes = 0;
  let chars = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > MAX_BYTES || chars >= MAX_CHARS) break;
    out += ch;
    bytes += n;
    chars++;
  }
  return out;
}

// A name the person or an agent typed, for a file with this extension: the
// extension is not doubled ("clip.mp4" stays "clip").
export function userName(name, ext) {
  let s = String(name ?? '').trim();
  if (ext && s.toLowerCase().endsWith(ext.toLowerCase())) s = s.slice(0, -ext.length);
  return safeName(s, '');
}

// The folder an agent asked for: an absolute path, "~/..." (the home folder),
// or a path inside the download folder from Settings. A relative path that
// climbs out of the download folder ("../..") is refused, so a typo never
// lands files somewhere odd.
export function resolveFolder(folder, base) {
  const f = String(folder).trim();
  if (!f) return base;
  if (f === '~' || f.startsWith('~/') || f.startsWith('~\\')) return path.join(os.homedir(), f.slice(1));
  if (path.isAbsolute(f)) return path.resolve(f);
  const p = path.resolve(base, f);
  const rel = path.relative(base, p);
  if (rel.startsWith('..') || path.isAbsolute(rel))
    throw new Error(`The folder "${f}" leaves the download folder (${base}). Give an absolute path, "~/...", or a folder inside the download folder.`);
  return p;
}
