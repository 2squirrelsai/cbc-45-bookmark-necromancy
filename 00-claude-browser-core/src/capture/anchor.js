/**
 * W3C Web Annotation selectors. The hardest correct thing in this package —
 * do not reimplement per app.
 *
 * Returning null is a FEATURE: it means the passage was edited or removed, and
 * apps 02, 27 and 46 report exactly that to the user off this null.
 *
 * Two layers:
 *
 *   pure    quoteFrom / levenshteinRatio / resolveQuote operate on plain text.
 *           No DOM, no Chrome API. This is where the cascade actually lives and
 *           where the unit tests are (test/anchor.test.js).
 *   shell   createAnchor / resolveAnchor convert between a DOM Range and text
 *           offsets, then delegate. Verified in the browser against the five
 *           fixture page types, not in node.
 *
 * The split exists because the cascade is string work and string work should be
 * testable without a fake DOM standing between the test and the thing tested.
 */

/** Characters of context captured either side of the quote (W3C convention). */
export const CONTEXT_CHARS = 32;

/** Below this Levenshtein ratio a fuzzy candidate is not the same passage. */
export const FUZZY_THRESHOLD = 0.8;

/**
 * Approximate matching is O(text x quote). On a very large document with a long
 * quote that is enough work to stall the thread we run on, so it is bounded.
 * Hitting the bound returns null — the same answer as "not found" — which is
 * safe: the caller reports the passage as changed rather than mis-anchoring it.
 */
export const MAX_FUZZY_CELLS = 25_000_000;

// ── pure core ───────────────────────────────────────────────────────────────

/**
 * Build a TextQuoteSelector for text[start..end).
 * Context is clamped at document boundaries rather than padded.
 *
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {number} [ctx]
 * @returns {{exact:string, prefix:string, suffix:string}}
 */
export function quoteFrom(text, start, end, ctx = CONTEXT_CHARS) {
  if (typeof text !== 'string') throw new TypeError('quoteFrom requires a string');
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  return {
    exact: text.slice(s, e),
    prefix: text.slice(Math.max(0, s - ctx), s),
    suffix: text.slice(e, Math.min(text.length, e + ctx))
  };
}

/**
 * Levenshtein edit distance. Two rows, so memory is O(min(a,b)).
 * @param {string} a @param {string} b @returns {number}
 */
export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (a.length > b.length) [a, b] = [b, a];

  let prev = Array.from({ length: a.length + 1 }, (_, i) => i);
  const curr = new Array(a.length + 1);

  for (let j = 1; j <= b.length; j++) {
    curr[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[i] = Math.min(curr[i - 1] + 1, prev[i] + 1, prev[i - 1] + cost);
    }
    prev = curr.slice();
  }
  return prev[a.length];
}

/**
 * Similarity in [0, 1], defined as 1 - distance / max(length).
 *
 * The spec says "Levenshtein ratio >= 0.8" without defining ratio; this is the
 * definition the 0.8 threshold is calibrated against. Two empty strings are
 * identical, so they score 1 rather than dividing by zero.
 *
 * @param {string} a @param {string} b @returns {number}
 */
export function levenshteinRatio(a, b) {
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  return 1 - levenshtein(a, b) / longest;
}

const commonSuffixLen = (a, b) => {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
};

const commonPrefixLen = (a, b) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/**
 * Step 1 — every exact occurrence, ranked by how much of the recorded prefix and
 * suffix actually surrounds it. A quote that appears twice on the page is the
 * normal case, not the exotic one, and context is what makes the choice
 * deterministic instead of "whichever came first".
 */
function matchExact(text, { exact, prefix = '', suffix = '' }, position) {
  const hits = [];
  for (let i = text.indexOf(exact); i !== -1; i = text.indexOf(exact, i + 1)) hits.push(i);
  if (!hits.length) return null;
  if (hits.length === 1) return { start: hits[0], end: hits[0] + exact.length, via: 'exact' };

  let best = hits[0];
  let bestScore = -1;
  for (const at of hits) {
    const before = text.slice(Math.max(0, at - prefix.length), at);
    const after = text.slice(at + exact.length, at + exact.length + suffix.length);
    let score = commonSuffixLen(before, prefix) + commonPrefixLen(after, suffix);
    // Position is a tie-breaker only: offsets drift the moment anything above
    // the passage changes, so they must never outrank real context.
    if (position && Number.isFinite(position.start)) {
      score += 1 / (1 + Math.abs(at - position.start));
    }
    if (score > bestScore) { bestScore = score; best = at; }
  }
  return { start: best, end: best + exact.length, via: 'exact' };
}

/*
 * A note on the TextPositionSelector, which TECH-SPEC §3 lists as its own
 * resolution step ("2. Position offsets, validated against the quote").
 *
 * Implemented literally, that step cannot do useful work here, and an earlier
 * revision of this file was actively harmful because of it. Either the text at
 * the recorded offsets equals the quote — in which case step 1 already found it,
 * since it searches the whole document for that same string — or it does not, in
 * which case returning the recorded offsets returns the wrong span. The harmful
 * version accepted "close enough" at those offsets and handed back the offsets
 * themselves, so a passage that had grown by three characters resolved to a
 * range clipped mid-word.
 *
 * The offsets are still load-bearing; they are just a hint rather than a result:
 *
 *   - matchExact uses them to break ties between duplicate occurrences
 *   - matchFuzzy uses them to seed its search window
 *
 * That is the useful content of step 2, applied where it helps and unable to
 * produce a boundary that the quote itself did not justify.
 */

/**
 * Best approximate occurrence of `exact` anywhere in `text`.
 *
 * Standard approximate-substring DP: seeding row 0 with zeros lets a match begin
 * at any offset, so the minimum in the final row is the best end position. A
 * parallel array carries each cell's start offset, which is what makes the
 * matched span recoverable without a second pass.
 */
function bestApproxMatch(text, exact) {
  const m = exact.length;
  const n = text.length;
  if (!m || !n) return null;

  let prevDist = new Array(n + 1).fill(0);
  let prevFrom = Array.from({ length: n + 1 }, (_, j) => j);
  const currDist = new Array(n + 1);
  const currFrom = new Array(n + 1);

  for (let i = 1; i <= m; i++) {
    currDist[0] = i;
    currFrom[0] = 0;
    for (let j = 1; j <= n; j++) {
      const cost = exact[i - 1] === text[j - 1] ? 0 : 1;
      const sub = prevDist[j - 1] + cost;   // consume one of each
      const del = prevDist[j] + 1;          // quote char missing from text
      const ins = currDist[j - 1] + 1;      // text has an extra char

      if (sub <= del && sub <= ins) { currDist[j] = sub; currFrom[j] = prevFrom[j - 1]; }
      else if (del <= ins)          { currDist[j] = del; currFrom[j] = prevFrom[j]; }
      else                          { currDist[j] = ins; currFrom[j] = currFrom[j - 1]; }
    }
    prevDist = currDist.slice();
    prevFrom = currFrom.slice();
  }

  let bestEnd = -1;
  let bestDist = Infinity;
  for (let j = 1; j <= n; j++) {
    if (prevDist[j] < bestDist) { bestDist = prevDist[j]; bestEnd = j; }
  }
  if (bestEnd < 0) return null;

  const start = prevFrom[bestEnd];
  const matched = text.slice(start, bestEnd);
  const ratio = 1 - bestDist / Math.max(m, matched.length);
  if (ratio < FUZZY_THRESHOLD) return null;

  return { start, end: bestEnd, ratio };
}

/**
 * Step 3 — fuzzy match, windowed first.
 *
 * A full-document scan is quadratic: ~700ms over 200KB, which is a visible
 * stall wherever this runs. But an edited passage almost never travels far from
 * where it was recorded, so the window around the old offsets is tried first
 * and answers the common case in microseconds. The whole-document scan stays as
 * the fallback for a passage that genuinely moved, bounded by MAX_FUZZY_CELLS.
 */
function matchFuzzy(text, { exact }, position) {
  const m = exact.length;
  if (!m || !text.length) return null;

  if (position && Number.isFinite(position.start)) {
    const pad = Math.max(2000, m * 4);
    const from = Math.max(0, position.start - pad);
    const to = Math.min(text.length, (position.end ?? position.start + m) + pad);
    const hit = bestApproxMatch(text.slice(from, to), exact);
    if (hit) return { start: hit.start + from, end: hit.end + from, via: 'fuzzy', ratio: hit.ratio };
  }

  if (m * text.length > MAX_FUZZY_CELLS) return null;
  const hit = bestApproxMatch(text, exact);
  return hit ? { ...hit, via: 'fuzzy' } : null;
}

/**
 * The cascade, over plain text.
 *
 *   1. exact quote match, disambiguated by prefix/suffix and by the recorded
 *      offsets when context alone leaves a tie
 *   2. fuzzy quote match at ratio >= 0.8, searched first in the window around
 *      the recorded offsets and then across the document
 *   3. null — the passage has changed or been removed
 *
 * See the note above matchFuzzy for why the TextPositionSelector is a hint to
 * both steps rather than a step of its own.
 *
 * @param {string} text
 * @param {{quote:{exact:string, prefix?:string, suffix?:string}, position?:{start:number,end:number}}} anchor
 * @returns {{start:number, end:number, via:'exact'|'fuzzy'}|null}
 */
export function resolveQuote(text, anchor) {
  if (typeof text !== 'string' || !anchor?.quote) return null;
  const { quote, position } = anchor;
  if (typeof quote.exact !== 'string' || !quote.exact.length) return null;

  return matchExact(text, quote, position)
      ?? matchFuzzy(text, quote, position)
      ?? null;
}

// ── DOM shell ───────────────────────────────────────────────────────────────

/**
 * Elements whose text is not page text. Excluded from the flattened offset
 * space so that a `<style>` block does not shift every anchor beneath it.
 *
 * Capture and resolution have to agree on this exactly, or offsets recorded on
 * one side land somewhere else on the other. capture/extract.js does not import
 * it — its extractor is serialized into the page and cannot close over module
 * scope — so the list is passed to it as an argument instead. One source of
 * truth, travelling as data.
 *
 * The rule is deliberately structural rather than visual: `display:none` and
 * friends depend on layout, which differs between the capture and the reload,
 * and an offset space that moves with the stylesheet is not an offset space.
 */
export const SKIP_TAGS = ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'];

const SKIP = new Set(SKIP_TAGS);

/**
 * Flatten a subtree to text, remembering where each text node landed, so an
 * offset can be turned back into a Range.
 * @returns {{text:string, nodes:Array<{node:Text, start:number, end:number}>}}
 */
export function flattenText(root) {
  const doc = root.ownerDocument ?? document;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      SKIP.has(n.parentElement?.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  });
  const nodes = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const start = text.length;
    text += node.data;
    nodes.push({ node, start, end: text.length });
  }
  return { text, nodes };
}

const flatten = flattenText;

/** Offset of (container, offset) within the flattened text, or -1. */
function offsetOf(nodes, container, offset) {
  if (container.nodeType === Node.TEXT_NODE) {
    const entry = nodes.find((e) => e.node === container);
    return entry ? entry.start + offset : -1;
  }
  // An element boundary: take the start of the text node at that child index.
  const child = container.childNodes[offset];
  if (!child) {
    const last = nodes[nodes.length - 1];
    return last ? last.end : -1;
  }
  const entry = nodes.find((e) => e.node === child || child.contains?.(e.node));
  return entry ? entry.start : -1;
}

/** CSS path — a last-resort hint, never load-bearing. */
function cssPath(node) {
  const el = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  if (!el) return '';
  const parts = [];
  for (let cur = el; cur && cur.nodeType === Node.ELEMENT_NODE; cur = cur.parentElement) {
    const tag = cur.localName;
    const siblings = cur.parentElement
      ? [...cur.parentElement.children].filter((c) => c.localName === tag)
      : [cur];
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(cur) + 1})` : tag);
    if (cur.id) { parts[0] = `#${CSS.escape(cur.id)}`; break; }
  }
  return parts.join(' > ');
}

/**
 * @param {Range} range
 * @param {Element} [root]
 * @returns {import('./types.js').Anchor}
 */
export function createAnchor(range, root = document.body) {
  const { text, nodes } = flatten(root);
  const start = offsetOf(nodes, range.startContainer, range.startOffset);
  const end = offsetOf(nodes, range.endContainer, range.endOffset);
  if (start < 0 || end < 0) throw new Error('range is not inside the given root');

  return {
    quote: quoteFrom(text, start, end),
    position: { start, end },
    path: cssPath(range.startContainer)
  };
}

/**
 * @param {import('./types.js').Anchor} anchor
 * @param {Document} [doc]
 * @returns {Range|null} null means the passage changed or was removed
 */
export function resolveAnchor(anchor, doc = document) {
  const root = doc.body;
  if (!root) return null;
  const { text, nodes } = flatten(root);
  const hit = resolveQuote(text, anchor);
  if (!hit) return null;

  const locate = (offset, preferEnd) => {
    const entry = nodes.find((e) => (preferEnd ? offset > e.start && offset <= e.end
                                               : offset >= e.start && offset < e.end));
    return entry ? { node: entry.node, offset: offset - entry.start } : null;
  };

  const from = locate(hit.start, false) ?? locate(hit.start, true);
  const to = locate(hit.end, true) ?? locate(hit.end, false);
  if (!from || !to) return null;

  const range = doc.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
}
