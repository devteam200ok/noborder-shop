// Tiny HTML helpers for the build. Every interpolated value is escaped
// unless it is wrapped in raw(). Arrays are joined, null/false print nothing.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

class Raw {
  constructor(s) { this.s = String(s); }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(s ?? '');

function part(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new Raw(out);
}

// attrs({ href: '/x', hidden: true, title: null }) -> ' href="/x" hidden'
export function attrs(o) {
  let s = '';
  for (const [k, v] of Object.entries(o)) {
    if (v == null || v === false) continue;
    s += v === true ? ` ${k}` : ` ${k}="${esc(v)}"`;
  }
  return raw(s);
}

// JSON for <script type="application/json"> and JSON-LD blocks.
export const json = (o) => raw(JSON.stringify(o).replace(/</g, '\\u003c').replace(/-->/g, '--\\u003e'));

// Markdown-lite for product descriptions, the about text and policies:
// paragraphs, line breaks, ## headings, - lists, 1. lists, **bold**, *italic*, [link](https://…).
// HTML in the source is always escaped.
export function md(src) {
  const text = String(src ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return raw('');
  const inline = (s) => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:|tel:|\/)[^\s)]+)\)/g, (m, t, u) => {
      const ext = /^https?:/.test(u);
      return `<a href="${u}"${ext ? ' rel="noopener" target="_blank"' : ''}>${t}</a>`;
    });
  const blocks = text.split(/\n{2,}/);
  const out = blocks.map((b) => {
    const lines = b.split('\n');
    const h = /^(#{1,3})\s+(.*)$/.exec(lines[0]);
    if (h && lines.length === 1) {
      const level = Math.min(4, h[1].length + 1);
      return `<h${level}>${inline(h[2])}</h${level}>`;
    }
    if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
    }
    if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
      return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`;
    }
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  });
  return raw(out.join('\n'));
}

// Plain text from markdown-lite, for meta descriptions and notifications.
export function plain(src, max = 0) {
  let s = String(src ?? '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*#>`]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (max && s.length > max) {
    const seg = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment) : [...s];
    if (seg.length > max) s = seg.slice(0, max - 1).join('').replace(/\s+\S*$/, '') + '…';
  }
  return s;
}

// Removes template indentation. Only whitespace that contains a line break is
// touched, so spaces between inline elements on one line are kept.
export function minify(s) {
  return String(s)
    .replace(/>[ \t]*\n\s*</g, '><')
    .replace(/\n\s+/g, '\n')
    .trim();
}
