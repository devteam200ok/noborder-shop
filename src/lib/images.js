// Reads image width and height without dependencies (PNG, JPEG, GIF, WebP, AVIF, SVG).
// The build uses it to write width/height attributes, which stops layout shift.

import { readFileSync } from 'node:fs';

export function imageSize(file) {
  let b;
  try { b = readFileSync(file); } catch { return null; }
  if (b.length < 24) return null;

  // PNG
  if (b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };

  // GIF
  if (b.toString('ascii', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };

  // WebP
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    return null;
  }

  // JPEG
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }

  // AVIF / HEIF: the first 'ispe' box holds the size.
  if (b.toString('ascii', 4, 8) === 'ftyp') {
    const at = b.indexOf('ispe');
    if (at > 0 && at + 16 <= b.length) return { w: b.readUInt32BE(at + 8), h: b.readUInt32BE(at + 12) };
    return null;
  }

  // SVG
  const head = b.toString('utf8', 0, Math.min(b.length, 2048));
  if (/<svg[\s>]/i.test(head)) {
    const tag = /<svg[^>]*>/i.exec(head)?.[0] || '';
    const num = (name) => {
      const m = new RegExp(`\\s${name}=["']([\\d.]+)(px)?["']`, 'i').exec(tag);
      return m ? Math.round(Number(m[1])) : 0;
    };
    let w = num('width');
    let h = num('height');
    const vb = /viewBox=["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
    if ((!w || !h) && vb) { w = Math.round(Number(vb[1])); h = Math.round(Number(vb[2])); }
    return w && h ? { w, h } : null;
  }
  return null;
}
