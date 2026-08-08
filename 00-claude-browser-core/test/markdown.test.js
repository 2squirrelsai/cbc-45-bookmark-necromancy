/**
 * capture/markdown.js — the DOM-free parts.
 *
 * `convert()` itself needs a real DOMParser and is verified in Chromium rather
 * than against a fake DOM: a hand-rolled DOM good enough to test a serializer
 * is a second implementation of the thing under test, and it will agree with
 * the code rather than with the browser. The helpers below have no DOM
 * dependency worth faking, so they get real tests here.
 *
 * Chromium-verified cases, as of Stage 2: headings with inline markup,
 * relative link and image absolutization, nested and ordered lists, fenced code
 * with language detection, code containing its own fence, tables with and
 * without a header row, pipes inside cells, blockquotes, script/style removal,
 * and mailto links left alone.
 *
 * Run: npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { absolutize, codeLanguage, fenceFor } from '../src/capture/markdown.js';

const BASE = 'https://example.com/a/b/page.html';

describe('absolutize', () => {
  test('resolves root-relative and document-relative URLs', () => {
    assert.equal(absolutize('/docs/spec', BASE), 'https://example.com/docs/spec');
    assert.equal(absolutize('../img/x.png', BASE), 'https://example.com/a/img/x.png');
    assert.equal(absolutize('sibling.html', BASE), 'https://example.com/a/b/sibling.html');
  });

  test('leaves absolute URLs alone', () => {
    assert.equal(absolutize('https://other.test/x', BASE), 'https://other.test/x');
  });

  test('does not rewrite non-navigational schemes', () => {
    // Running mailto: or data: through the URL resolver mangles them, and a
    // captured page full of broken contact links is worse than no rewriting.
    assert.equal(absolutize('mailto:a@b.com', BASE), 'mailto:a@b.com');
    assert.equal(absolutize('tel:+15551234', BASE), 'tel:+15551234');
    assert.equal(absolutize('data:text/plain,hi', BASE), 'data:text/plain,hi');
  });

  test('survives an unparseable href and a missing base', () => {
    assert.equal(absolutize(''), '');
    assert.equal(absolutize('/x'), '/x');            // relative with no base to resolve against
    assert.doesNotThrow(() => absolutize('http://[', BASE));
  });
});

describe('fenceFor', () => {
  test('uses three backticks for ordinary code', () => {
    assert.equal(fenceFor('const x = 1'), '```');
  });

  test('grows past any run of backticks inside the code', () => {
    // A snippet that is itself markdown would otherwise terminate its own fence.
    assert.equal(fenceFor('a ``b`` c'), '```');
    assert.equal(fenceFor('```\nnested\n```'), '````');
    assert.equal(fenceFor('`'.repeat(7)), '`'.repeat(8));
  });
});

describe('codeLanguage', () => {
  // Duck-typed rather than a DOM fake: the function reads getAttribute,
  // classList and querySelector, and nothing else about a node.
  const el = ({ cls = [], attrs = {}, code = null }) => ({
    classList: cls,
    getAttribute: (k) => attrs[k] ?? null,
    querySelector: () => code
  });

  test('reads the common highlighter class conventions', () => {
    assert.equal(codeLanguage(el({ cls: ['language-python'] })), 'python');
    assert.equal(codeLanguage(el({ cls: ['lang-go'] })), 'go');
    assert.equal(codeLanguage(el({ cls: ['highlight-source-ts'] })), 'ts');
    assert.equal(codeLanguage(el({ cls: ['line-numbers', 'language-c++'] })), 'c++');
  });

  test('prefers an explicit data attribute', () => {
    assert.equal(codeLanguage(el({ cls: ['language-js'], attrs: { 'data-lang': 'jsx' } })), 'jsx');
  });

  test('looks at the inner <code> before the <pre>', () => {
    const inner = el({ cls: ['language-rust'] });
    assert.equal(codeLanguage(el({ cls: ['language-txt'], code: inner })), 'rust');
  });

  test('returns empty string when there is nothing to go on', () => {
    assert.equal(codeLanguage(el({ cls: ['prettyprint'] })), '');
    assert.equal(codeLanguage(el({})), '');
  });
});
