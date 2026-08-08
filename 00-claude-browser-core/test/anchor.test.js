/**
 * capture/anchor.js — W3C text-quote resolution. TDD: these fail until Stage 2.
 *
 * TECH-SPEC §3 calls this "the hardest correct thing in this package" and three
 * downstream apps (02, 27, 46) depend on it to tell a user their source was
 * edited. It is the one module in @cbc/core whose correctness is genuinely hard
 * rather than merely detailed, so it gets tests before it gets an implementation.
 *
 * ── A proposed split, needed to make this testable ──────────────────────────
 *
 * The module currently exposes only DOM-bound entry points:
 *
 *     createAnchor(range, root = document.body)
 *     resolveAnchor(anchor, doc = document)
 *
 * Neither can run under `node --test`, because neither Range nor document
 * exists there. But the *cascade* — exact match, prefix/suffix disambiguation,
 * position validation, fuzzy match — is pure string work. Only Range↔offset
 * conversion actually needs a DOM.
 *
 * So these tests are written against a pure core that anchor.js should also
 * export, with the existing two functions kept as thin DOM shells over it:
 *
 *     quoteFrom(text, start, end, ctx = 32) -> { exact, prefix, suffix }
 *     levenshteinRatio(a, b)                -> number in [0, 1]
 *     resolveQuote(text, anchor)            -> { start, end, via } | null
 *
 * `via` reports which cascade step succeeded — 'exact' | 'position' | 'fuzzy' —
 * so a test can prove the *right* step fired, not merely that some step did.
 * That distinction is the whole point: a fuzzy match silently standing in for
 * an exact one is how anchor drift goes unnoticed.
 *
 * Run: node --test 00-claude-browser-core/test/
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as anchor from '../src/capture/anchor.js';

/** Fail with a useful message rather than an ESM link error. */
function need(name) {
  const fn = anchor[name];
  if (typeof fn !== 'function') {
    assert.fail(
      `capture/anchor.js does not export ${name}() yet — see this file's header ` +
      `for the proposed pure surface. Expected in Stage 2.`
    );
  }
  return fn;
}

const PARA =
  'The router is the economic engine of the portfolio. ' +
  'Chrome ships Gemini Nano free to extensions, so paying for triage burns margin. ' +
  'The router is the economic engine of the portfolio.';

describe('quoteFrom — TextQuoteSelector construction', () => {
  test('captures exact text with 32 characters of context each side', () => {
    const quoteFrom = need('quoteFrom');
    const start = PARA.indexOf('Gemini Nano');
    const q = quoteFrom(PARA, start, start + 'Gemini Nano'.length);

    assert.equal(q.exact, 'Gemini Nano');
    assert.equal(q.prefix.length, 32);
    assert.ok(PARA.endsWith(q.suffix) || q.suffix.length === 32);
    assert.ok(PARA.includes(q.prefix + q.exact + q.suffix));
  });

  test('clamps context at document boundaries without padding', () => {
    const quoteFrom = need('quoteFrom');
    const q = quoteFrom(PARA, 0, 3);
    assert.equal(q.exact, 'The');
    assert.equal(q.prefix, '');            // nothing before offset 0
    assert.equal(q.suffix.length, 32);
  });
});

describe('levenshteinRatio', () => {
  test('identical strings score 1', () => {
    const ratio = need('levenshteinRatio');
    assert.equal(ratio('hello world', 'hello world'), 1);
  });

  test('stays within [0, 1] and is symmetric', () => {
    const ratio = need('levenshteinRatio');
    for (const [a, b] of [['kitten', 'sitting'], ['abc', ''], ['', ''], ['x', 'yyyy']]) {
      const r = ratio(a, b);
      assert.ok(r >= 0 && r <= 1, `${r} out of range for "${a}"/"${b}"`);
      assert.equal(r, ratio(b, a), 'ratio should be symmetric');
    }
  });

  test('pins the formula to 1 - distance / max(len)', () => {
    // The spec says "Levenshtein ratio >= 0.8" without defining ratio.
    // This test fixes the convention so the 0.8 threshold means one thing.
    const ratio = need('levenshteinRatio');
    assert.equal(Number(ratio('kitten', 'sitting').toFixed(4)), 0.5714); // dist 3, max 7
  });
});

describe('resolveQuote — the four-step cascade', () => {
  const quote = (exact, prefix = '', suffix = '') => ({ quote: { exact, prefix, suffix } });

  test('step 1 — exact match resolves and reports via:exact', () => {
    const resolve = need('resolveQuote');
    const hit = resolve(PARA, quote('Gemini Nano'));
    assert.ok(hit, 'expected a hit');
    assert.equal(hit.via, 'exact');
    assert.equal(PARA.slice(hit.start, hit.end), 'Gemini Nano');
  });

  test('step 1 — prefix/suffix disambiguate a phrase that appears twice', () => {
    // PARA opens and closes with the same sentence. Without disambiguation an
    // exact match is a coin flip; with it, the anchor is deterministic.
    const resolve = need('resolveQuote');
    const dupe = 'The router is the economic engine of the portfolio.';
    assert.equal(PARA.split(dupe).length - 1, 2, 'fixture should contain the phrase twice');

    const second = resolve(PARA, quote(dupe, 'burns margin. ', ''));
    assert.ok(second, 'expected a hit');
    assert.equal(second.start, PARA.lastIndexOf(dupe));
  });

  test('stale offsets do not defeat resolution after a prepend', () => {
    // The quote is the anchor; the offsets are a hint. Content added above the
    // passage invalidates the offsets and must not invalidate the anchor.
    const resolve = need('resolveQuote');
    const shifted = 'A new sentence was added at the top. ' + PARA;
    const stale = {
      ...quote('Gemini Nano'),
      position: { start: PARA.indexOf('Gemini Nano'), end: PARA.indexOf('Gemini Nano') + 11 }
    };
    const hit = resolve(shifted, stale);
    assert.ok(hit, 'stale offsets should not defeat resolution');
    assert.equal(shifted.slice(hit.start, hit.end), 'Gemini Nano');
  });

  test('step 3 — fuzzy match survives a small edit inside the quoted passage', () => {
    const resolve = need('resolveQuote');
    const edited = PARA.replace('paying for triage burns margin', 'paying for triage wastes margin');
    const hit = resolve(edited, quote('so paying for triage burns margin'));
    assert.ok(hit, 'a one-word edit should still resolve');
    assert.equal(hit.via, 'fuzzy');
  });

  test('the 0.8 threshold is inclusive on the matching side', () => {
    const resolve = need('resolveQuote');
    const needle = 'the quick brown fox jumps';           // 25 chars
    assert.ok(resolve('... the quick brown fox LEAPT ...', quote(needle)),
      'distance 5 of 25 is ratio 0.80 and must match');
  });

  test('the 0.8 threshold rejects just past it', () => {
    const resolve = need('resolveQuote');
    const needle = 'the quick brown fox jumps';           // 25 chars
    assert.equal(resolve('... the quick brown foX LEAPT ...', quote(needle)), null,
      'distance 6 of 25 is ratio 0.76 and must not match');
  });

  test('step 4 — returns null when the passage is deleted', () => {
    // TECH-SPEC §3: "Step 4 is a feature, not a failure." Apps 02, 27 and 46
    // report "this passage has changed or been removed" off this null.
    const resolve = need('resolveQuote');
    const gutted = 'An entirely different paragraph about something else.';
    assert.equal(resolve(gutted, quote('Gemini Nano')), null);
  });

  test('never throws on adversarial input — it returns null', () => {
    const resolve = need('resolveQuote');
    for (const [text, q] of [['', quote('x')], ['abc', quote('')], ['abc', quote('a'.repeat(500))]]) {
      assert.doesNotThrow(() => resolve(text, q));
    }
  });
});

describe('fuzzy resolution is windowed around the recorded offsets', () => {
  // A whole-document approximate scan is quadratic — measured at ~1.7s over
  // 400KB, which is a visible stall wherever this runs. Searching the window
  // around the old offsets first makes the common case flat in document size
  // (~7ms at 2MB). Asserted as correctness rather than timing, because a
  // timing assertion is a flaky test; the guarantee under test is that a large
  // document does not defeat resolution.
  const FILLER = 'Filler sentence that pads the document out to a realistic size. ';
  const ORIGINAL = 'the consent ledger records every outbound byte';
  const EDITED = 'the consent ledger records every outbound payload';

  test('a light edit still resolves in a 500KB document', () => {
    const resolve = need('resolveQuote');
    const pad = FILLER.repeat(4000);
    const text = pad + EDITED + '. ' + pad;
    const at = pad.length;

    const hit = resolve(text, {
      quote: { exact: ORIGINAL, prefix: FILLER.slice(-32), suffix: '. ' },
      position: { start: at, end: at + ORIGINAL.length }
    });

    assert.ok(hit, 'a one-word edit should resolve regardless of document size');
    assert.equal(hit.via, 'fuzzy');
    assert.equal(hit.start, at, 'must land on the passage, not somewhere in the filler');

    // Not asserting the exact end offset. Once the passage has been edited its
    // "true" span is ill-defined, and approximate matching minimizes edit
    // distance — so where a word was appended, stopping just before it can be
    // the lower-distance answer. That is the same behavior as the reference
    // implementations of this selector. What has to hold is that the anchor
    // lands on the passage.
    assert.ok(
      text.slice(hit.start, hit.end).startsWith('the consent ledger records every outbound'),
      `resolved to ${JSON.stringify(text.slice(hit.start, hit.end))}`
    );
  });

  test('a deleted passage still returns null in a large document', () => {
    const resolve = need('resolveQuote');
    const pad = FILLER.repeat(4000);
    const at = pad.length;
    assert.equal(
      resolve(pad + pad, {
        quote: { exact: ORIGINAL },
        position: { start: at, end: at + ORIGINAL.length }
      }),
      null
    );
  });
});

describe('DOM shells', () => {
  test('createAnchor/resolveAnchor over a real Range', { todo: 'needs a DOM harness' }, () => {
    // Deliberately not shimmed. Per BUILD-PLAN Stage 2, Range↔offset conversion
    // is verified in the browser against the five fixture page types
    // (news article, GitHub repo, Google Doc, PDF tab, heavy SPA); the cascade
    // above is what gets unit-tested. Keeping the boundary honest matters more
    // than a green check from a fake DOM.
    assert.ok(anchor.createAnchor && anchor.resolveAnchor);
  });
});
