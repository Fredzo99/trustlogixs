// Allow-list cleaner for the rich-text email editor: unknown tags are dropped, all attributes
// are removed except safe link addresses, and every piece of text is re-escaped.
const ALLOWED = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'a', 'div', 'h2', 'h3', 'blockquote']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const decodeEntities = (s) => s.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e) => ENTITIES[e]);

export function sanitizeHtml(input) {
  const source = String(input ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|svg|math|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  let out = '';
  const open = [];
  for (const part of source.split(/(<\/?[a-zA-Z][^<>]*>)/)) {
    const tag = part.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>$/);
    if (!tag) { out += escapeHtml(decodeEntities(part)); continue; }
    const [, closing, rawName, attrs] = tag;
    const name = rawName.toLowerCase();
    if (!ALLOWED.has(name)) continue;
    if (name === 'br') { out += '<br>'; continue; }
    if (closing) {
      const at = open.lastIndexOf(name);
      if (at < 0) continue;
      while (open.length > at) out += `</${open.pop()}>`;
      continue;
    }
    let extra = '';
    if (name === 'a') {
      const href = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const url = decodeEntities((href?.[1] ?? href?.[2] ?? '').trim());
      if (/^(https?:\/\/|mailto:)/i.test(url)) extra = ` href="${escapeHtml(url)}"`;
    }
    open.push(name);
    out += `<${name}${extra}>`;
  }
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

export const htmlToText = (html) => decodeEntities(
  String(html)
    .replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/g, '$2 ($1)')
    .replace(/<li>/g, '\n- ')
    .replace(/<br>|<\/(p|div|h2|h3|ul|ol|blockquote)>/g, '\n')
    .replace(/<[^>]+>/g, ''),
).replace(/\n{3,}/g, '\n\n').trim();
