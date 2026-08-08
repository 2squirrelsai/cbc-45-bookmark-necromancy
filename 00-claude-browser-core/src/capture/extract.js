/**
 * DOM -> PageCapture. The extractor body runs in the page via
 * chrome.scripting.executeScript in the ISOLATED world — it needs no page JS.
 *
 * Two halves, and the boundary between them matters:
 *
 *   extractInPage   serialized and injected. Cannot close over module scope, so
 *                   everything it needs arrives in `args`. Returns plain data:
 *                   the flattened body text plus block offsets into it.
 *   capturePage     runs in the extension. Turns those offsets into anchors
 *                   using capture/anchor.js, so quote construction has one
 *                   implementation rather than one per side of the boundary.
 *
 * Blocks carry offsets into the same flattened text space that
 * anchor.resolveAnchor() rebuilds later, which is what lets a highlight survive
 * a reload. SKIP_TAGS travels as an argument for exactly that reason.
 */
import { quoteFrom, SKIP_TAGS } from './anchor.js';
import { CAPTURE_ERRORS } from './types.js';

/** Typed failure. Returned, not thrown — every app surfaces the same message. */
export class CaptureError extends Error {
  /** @param {string} code one of CAPTURE_ERRORS @param {string} [detail] */
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'CaptureError';
    this.code = code;
  }
}

/** @param {unknown} v @returns {v is CaptureError} */
export const isCaptureError = (v) => v instanceof CaptureError;

/** Pages Chrome refuses to inject into. Checked before the call when we know the
 *  URL, and again by classifying the failure when we do not. */
const RESTRICTED = /^(chrome|edge|about|devtools|view-source|chrome-extension|moz-extension):/i;
const RESTRICTED_HOSTS = [/^chromewebstore\.google\.com$/i, /^chrome\.google\.com$/i];

/** @param {string} [url] */
export function isRestrictedUrl(url) {
  if (!url) return false;
  if (RESTRICTED.test(url)) return true;
  try {
    const { hostname, protocol, pathname } = new URL(url);
    if (protocol === 'file:') return true;
    if (RESTRICTED_HOSTS.some((re) => re.test(hostname))) return true;
    if (/^chrome\.google\.com$/i.test(hostname) && pathname.startsWith('/webstore')) return true;
  } catch { /* not a parseable URL — let the injection decide */ }
  return false;
}

/**
 * The injected extractor. Self-contained by necessity: executeScript stringifies
 * this function, so a reference to anything outside it is a ReferenceError in
 * the page.
 *
 * @param {{mode:string, skipTags:string[], intent?:string}} opts
 */
function extractInPage({ mode, skipTags }) {
  const SKIP = new Set(skipTags);

  // ── flattened text space, identical rule to anchor.flattenText ────────────
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      SKIP.has(n.parentElement?.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  });
  const spans = [];
  let bodyText = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    spans.push({ node: n, start: bodyText.length });
    bodyText += n.data;
  }

  const offsetsOf = (el) => {
    let start = -1;
    let end = -1;
    for (const s of spans) {
      if (el.contains(s.node)) {
        if (start < 0) start = s.start;
        end = s.start + s.node.data.length;
      }
    }
    return start < 0 ? null : { start, end };
  };

  // ── chrome stripping ──────────────────────────────────────────────────────
  const JUNK_SELECTOR = [
    'nav', 'aside', 'footer', 'header', 'form', 'button', 'noscript',
    '[role=banner]', '[role=navigation]', '[role=complementary]',
    '[role=contentinfo]', '[role=search]', '[aria-hidden=true]', '[hidden]',
    // Cookie and consent furniture, by the identifiers these libraries ship with.
    '#onetrust-consent-sdk', '#onetrust-banner-sdk', '.ot-sdk-container',
    '#CybotCookiebotDialog', '#cookie-banner', '#cookie-notice', '#cookie-consent',
    '.cookie-banner', '.cookie-notice', '.cookie-consent', '.gdpr-banner',
    '[id*="cookie-consent" i]', '[class*="cookie-consent" i]',
    '[aria-label*="cookie" i]', '[data-testid*="cookie" i]'
  ].join(',');

  const isStripped = (el) => {
    if (SKIP.has(el.tagName)) return true;
    if (el.matches?.(JUNK_SELECTOR)) return true;
    if (el.closest?.(JUNK_SELECTOR)) return true;
    const r = el.getBoundingClientRect?.();
    if (r && r.width === 0 && r.height === 0) return true;   // zero rendered size
    return false;
  };

  // ── article scoring ───────────────────────────────────────────────────────
  const linkDensity = (el) => {
    const total = el.innerText?.length || el.textContent.length || 1;
    let linked = 0;
    for (const a of el.querySelectorAll('a')) linked += a.textContent.length;
    return linked / total;
  };

  // Google Docs, Notion and most rich-text editors emit a <div> per line and no
  // <p> anywhere. Counting only <p> scores those documents at -1 and drops them
  // on the floor, so a run of text-bearing child divs counts as paragraphs too.
  const paraCount = (el) => {
    const semantic = el.querySelectorAll('p').length;
    if (semantic) return semantic;
    let loose = 0;
    for (const c of el.children) {
      if (/^(DIV|SECTION)$/.test(c.tagName) && (c.textContent || '').trim().length > 40) loose++;
    }
    return loose;
  };

  const scoreCandidate = (el) => {
    const text = el.textContent || '';
    if (text.length < 250) return -1;
    const paras = paraCount(el);
    if (!paras) return -1;
    const commas = (text.match(/,/g) || []).length;
    const density = linkDensity(el);
    if (density > 0.5) return -1;                  // a link list, not prose
    return text.length / 100 + paras * 3 + commas + (1 - density) * 25;
  };

  const pickArticle = () => {
    const semantic = document.querySelector('article, main, [role=main]');
    if (semantic && scoreCandidate(semantic) > 0) return semantic;
    let best = null;
    let bestScore = 0;
    for (const el of document.body.querySelectorAll('article, main, section, div')) {
      if (isStripped(el)) continue;
      const s = scoreCandidate(el);
      if (s > bestScore) { bestScore = s; best = el; }
    }
    return best;
  };

  // ── block collection ──────────────────────────────────────────────────────
  const BLOCK_TYPE = {
    H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
    P: 'para', UL: 'list', OL: 'list', PRE: 'code', TABLE: 'table', BLOCKQUOTE: 'quote'
  };

  const collect = (root) => {
    const out = [];
    const seen = new Set();
    for (const el of root.querySelectorAll(Object.keys(BLOCK_TYPE).join(','))) {
      if (isStripped(el)) continue;
      if (seen.has(el)) continue;
      // A <p> inside a <blockquote> belongs to the quote, not to itself.
      if (out.some((b) => b.el.contains(el))) continue;
      const text = (el.innerText ?? el.textContent ?? '').trim();
      if (!text) continue;
      const at = offsetsOf(el);
      if (!at) continue;
      el.querySelectorAll?.(Object.keys(BLOCK_TYPE).join(',')).forEach((d) => seen.add(d));
      out.push({ el, type: BLOCK_TYPE[el.tagName], text, html: el.outerHTML, ...at });
    }
    return out.map(({ el, ...rest }) => rest);
  };

  /**
   * Fallback for documents with no semantic block tags at all. Takes the
   * text-bearing leaves — an element with text of its own and no block-level
   * child that would be a better candidate — and calls each one a paragraph.
   * Only runs when the semantic pass found nothing, so a well-marked-up page
   * never pays for it.
   */
  const CONTAINERISH = /^(DIV|SECTION|ARTICLE|MAIN|LI|TD|SPAN)$/;

  const collectLoose = (root) => {
    const out = [];
    for (const el of root.querySelectorAll('div,section,article,main,li,td,span')) {
      if (isStripped(el)) continue;
      const hasBlockChild = [...el.children].some(
        (c) => CONTAINERISH.test(c.tagName) && (c.textContent || '').trim().length > 0
      );
      if (hasBlockChild) continue;
      const text = (el.innerText ?? el.textContent ?? '').trim();
      if (text.length < 20) continue;
      const at = offsetsOf(el);
      if (!at) continue;
      out.push({ type: 'para', text, html: el.outerHTML, ...at });
    }
    return out;
  };

  // ── mode selection ────────────────────────────────────────────────────────
  const sel = window.getSelection?.();
  const hasSelection = sel && !sel.isCollapsed && sel.toString().trim().length > 0;

  let blocks = [];
  let resolved = mode;

  if (mode === 'selection' || (hasSelection && mode !== 'full')) {
    if (!hasSelection) return { error: 'no_content', detail: 'nothing is selected' };
    resolved = 'selection';
    const range = sel.getRangeAt(0);
    const holder = range.commonAncestorContainer;
    const root = holder.nodeType === Node.TEXT_NODE ? holder.parentElement : holder;
    blocks = collect(root).filter((b) => b.text && sel.toString().includes(b.text.slice(0, 40)));
    if (!blocks.length) {
      const text = sel.toString().trim();
      const start = bodyText.indexOf(text);
      blocks = [{ type: 'para', text, html: `<p>${text}</p>`, start, end: start + text.length }];
    }
  } else if (mode === 'article' || mode === 'intent') {
    const root = pickArticle();
    if (root) {
      resolved = mode;
      blocks = collect(root);
      if (!blocks.length) blocks = collectLoose(root);
    }
    if (!blocks.length) {
      resolved = 'full';
      blocks = collect(document.body);
      if (!blocks.length) blocks = collectLoose(document.body);
    }
  } else {
    resolved = 'full';
    blocks = collect(document.body);
    if (!blocks.length) blocks = collectLoose(document.body);
  }

  if (!blocks.length) return { error: 'no_content', detail: 'no extractable blocks' };

  // ── metadata ──────────────────────────────────────────────────────────────
  const meta = (name) =>
    document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content || undefined;

  return {
    bodyText,
    blocks,
    mode: resolved,
    url: location.href,
    canonicalUrl: document.querySelector('link[rel=canonical]')?.href || location.href,
    title: (meta('og:title') || document.title || '').trim(),
    siteName: meta('og:site_name') || location.hostname,
    meta: {
      lang: document.documentElement.lang || 'und',
      wordCount: blocks.reduce((n, b) => n + (b.text.match(/\S+/g)?.length ?? 0), 0),
      byline: meta('author') || meta('article:author'),
      publishedAt: meta('article:published_time') || meta('date'),
      description: meta('og:description') || meta('description')
    }
  };
}

/** Chrome's refusal messages, which are all we get back for a blocked injection. */
const BLOCKED = /cannot be scripted|cannot access|chrome:\/\/|extension manifest|showing the extension/i;

/**
 * @param {{tabId:number, mode?:import('./types.js').CaptureMode, url?:string}} opts
 * @returns {Promise<import('./types.js').PageCapture|CaptureError>}
 */
export async function capturePage({ tabId, mode = 'article', url }) {
  if (isRestrictedUrl(url)) return new CaptureError(CAPTURE_ERRORS.RESTRICTED_PAGE, url);

  let raw;
  try {
    const [injected] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: extractInPage,
      args: [{ mode, skipTags: SKIP_TAGS }]
    });
    raw = injected?.result;
  } catch (err) {
    const message = String(err?.message ?? err);
    // A blocked injection and a missing grant look similar from here; the URL
    // check above catches what it can, and the rest is classified by message.
    return new CaptureError(
      BLOCKED.test(message) ? CAPTURE_ERRORS.RESTRICTED_PAGE : CAPTURE_ERRORS.NO_PERMISSION,
      message
    );
  }

  if (!raw) return new CaptureError(CAPTURE_ERRORS.NO_CONTENT, 'the extractor returned nothing');
  if (raw.error) return new CaptureError(raw.error, raw.detail);

  const { bodyText, blocks, ...rest } = raw;

  return {
    ...rest,
    capturedAt: new Date().toISOString(),
    blocks: blocks.map((b, i) => ({
      id: `b${i}`,
      type: b.type,
      text: b.text,
      // Markdown is filled in by capture/markdown.js, which needs the offscreen
      // document's DOMParser and so cannot run here.
      markdown: '',
      html: b.html,
      anchor: {
        quote: quoteFrom(bodyText, b.start, b.end),
        position: { start: b.start, end: b.end },
        path: ''
      }
    }))
  };
}

/** @returns {Promise<import('./types.js').PageCapture|CaptureError>} */
export async function captureSelection({ tabId, url }) {
  return capturePage({ tabId, mode: 'selection', url });
}
