/** DOM -> markdown. Offscreen only (needs DOMParser). Zero dependencies: write it.
 *  Preserves tables, fenced code with detected language, absolutizes URLs.
 *
 *  Called from wherever: a context with a DOMParser (offscreen, panel, options,
 *  content script) converts in place, and the service worker — which has no
 *  DOMParser and never will — round-trips to the offscreen document.
 */
import { ensureOffscreen } from '../offscreen/host.js';
import { envelope } from '../msg.js';

/** Inline characters that would otherwise change the meaning of the output. */
const ESCAPE = /([\\`*_[\]<>])/g;

const BLOCK_GAP = '\n\n';

/** @param {string} href @param {string} [baseUrl] */
export function absolutize(href, baseUrl) {
  if (!href) return '';
  if (/^(mailto|tel|data|javascript):/i.test(href)) return href;
  try { return new URL(href, baseUrl || undefined).href; } catch { return href; }
}

/** `language-js`, `lang-python`, `highlight-source-ts`, `data-lang="go"`. */
export function codeLanguage(pre) {
  const el = pre.querySelector('code') ?? pre;
  const attr = el.getAttribute?.('data-lang') || el.getAttribute?.('data-language');
  if (attr) return attr.trim();
  for (const cls of [...(el.classList ?? []), ...(pre.classList ?? [])]) {
    const m = /^(?:language|lang|highlight-source)-([\w+#-]+)$/i.exec(cls);
    if (m) return m[1];
  }
  return '';
}

/** A fence long enough to survive backticks in the body. */
export function fenceFor(code) {
  const longest = (code.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

function inline(node, baseUrl) {
  if (node.nodeType === 3) return node.data.replace(/\s+/g, ' ').replace(ESCAPE, '\\$1');
  if (node.nodeType !== 1) return '';

  const kids = () => [...node.childNodes].map((n) => inline(n, baseUrl)).join('');

  switch (node.tagName) {
    case 'BR': return '  \n';
    case 'STRONG': case 'B': return `**${kids()}**`;
    case 'EM': case 'I': return `*${kids()}*`;
    case 'DEL': case 'S': case 'STRIKE': return `~~${kids()}~~`;
    case 'CODE': {
      const text = node.textContent;
      const fence = text.includes('`') ? '``' : '`';
      const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
      return `${fence}${pad}${text}${pad}${fence}`;
    }
    case 'A': {
      const href = absolutize(node.getAttribute('href'), baseUrl);
      const label = kids().trim();
      return href ? `[${label || href}](${href})` : label;
    }
    case 'IMG': {
      const src = absolutize(node.getAttribute('src'), baseUrl);
      const alt = (node.getAttribute('alt') || '').replace(ESCAPE, '\\$1');
      return src ? `![${alt}](${src})` : '';
    }
    case 'SCRIPT': case 'STYLE': case 'NOSCRIPT': case 'TEMPLATE': return '';
    default: return kids();
  }
}

function listBlock(node, baseUrl, depth) {
  const ordered = node.tagName === 'OL';
  const start = Number(node.getAttribute('start') || 1);
  const pad = '  '.repeat(depth);
  const items = [...node.children].filter((c) => c.tagName === 'LI');

  return items.map((li, i) => {
    const marker = ordered ? `${start + i}. ` : '- ';
    const nested = [...li.children].filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
    const own = [...li.childNodes]
      .filter((c) => !nested.includes(c))
      .map((c) => (c.nodeType === 1 && /^(P|DIV)$/.test(c.tagName)
        ? block(c, baseUrl, depth)
        : inline(c, baseUrl)))
      .join('')
      .trim();
    const sub = nested.map((n) => '\n' + listBlock(n, baseUrl, depth + 1)).join('');
    return `${pad}${marker}${own}${sub}`;
  }).join('\n');
}

function tableBlock(node, baseUrl) {
  const rows = [...node.querySelectorAll('tr')].map((tr) =>
    [...tr.children]
      .filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
      .map((cell) => inline(cell, baseUrl).replace(/\|/g, '\\|').replace(/\n/g, ' ').trim())
  ).filter((cells) => cells.length);

  if (!rows.length) return '';

  const headerIsReal = !![...node.querySelectorAll('tr')][0]?.querySelector('th');
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const pad = (cells) => [...cells, ...Array(width - cells.length).fill('')];

  // GFM requires a header row. A table that never had one gets an empty one
  // rather than losing its first row of data to the delimiter.
  const header = headerIsReal ? pad(rows.shift()) : Array(width).fill('');
  const line = (cells) => `| ${cells.join(' | ')} |`;

  return [line(header), line(Array(width).fill('---')), ...rows.map((r) => line(pad(r)))].join('\n');
}

function block(node, baseUrl, depth = 0) {
  if (node.nodeType === 3) return node.data.trim() ? inline(node, baseUrl) : '';
  if (node.nodeType !== 1) return '';

  switch (node.tagName) {
    case 'SCRIPT': case 'STYLE': case 'NOSCRIPT': case 'TEMPLATE': return '';
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
      return `${'#'.repeat(Number(node.tagName[1]))} ${inline(node, baseUrl).trim()}`;
    case 'P': return inline(node, baseUrl).trim();
    case 'HR': return '---';
    case 'UL': case 'OL': return listBlock(node, baseUrl, depth);
    case 'TABLE': return tableBlock(node, baseUrl);
    case 'PRE': {
      const code = (node.querySelector('code') ?? node).textContent.replace(/\n$/, '');
      const fence = fenceFor(code);
      return `${fence}${codeLanguage(node)}\n${code}\n${fence}`;
    }
    case 'BLOCKQUOTE':
      return children(node, baseUrl, depth)
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
    default:
      return children(node, baseUrl, depth);
  }
}

const BLOCK_LEVEL = /^(P|DIV|SECTION|ARTICLE|MAIN|ASIDE|HEADER|FOOTER|H[1-6]|UL|OL|PRE|TABLE|BLOCKQUOTE|HR|FIGURE|FIGCAPTION)$/;

function children(node, baseUrl, depth) {
  const parts = [];
  let inlineRun = '';

  const flush = () => {
    const t = inlineRun.trim();
    if (t) parts.push(t);
    inlineRun = '';
  };

  for (const child of node.childNodes) {
    if (child.nodeType === 1 && BLOCK_LEVEL.test(child.tagName)) {
      flush();
      const b = block(child, baseUrl, depth);
      if (b.trim()) parts.push(b);
    } else {
      inlineRun += inline(child, baseUrl);
    }
  }
  flush();
  return parts.join(BLOCK_GAP);
}

/** The conversion itself. Requires a DOMParser in the current context. */
export function convert(html, baseUrl) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  return children(doc.body, baseUrl, 0)
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, BLOCK_GAP)
    .trim();
}

/** Offscreen-side handler for the 'md.convert' message kind. */
export async function mdHandler({ html, baseUrl }) {
  return convert(html, baseUrl);
}

/**
 * @param {string} html
 * @param {string} [baseUrl] relative URLs are resolved against this
 * @returns {Promise<string>}
 */
export async function toMarkdown(html, baseUrl) {
  if (typeof DOMParser !== 'undefined') return convert(html, baseUrl);

  // Service worker: no DOMParser, and no prospect of one.
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage(envelope('md.convert', { html, baseUrl }));
  if (!res) throw new Error('offscreen document did not respond to md.convert');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}
