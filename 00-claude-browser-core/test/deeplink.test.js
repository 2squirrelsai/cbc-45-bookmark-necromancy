/**
 * deeplink/claude-link.js — the floor tier.
 *
 * Link construction is pure and gets real tests. The probe and openInClaude
 * need a document, a custom-scheme handler and a clipboard, and are verified by
 * hand — there is no honest way to fake "the OS handed the URL to another app".
 *
 * Run: npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

globalThis.chrome ??= { storage: { local: { async get() { return {}; }, async set() {} } } };

const { buildLink, buildWebLink, Q_LIMIT, TARGETS, WEB_FALLBACK, WEB_ACCEPTS_Q } =
  await import('../src/deeplink/claude-link.js');

describe('buildLink — targets', () => {
  test('each target gets its documented scheme URL', () => {
    for (const [name, base] of Object.entries(TARGETS)) {
      assert.ok(buildLink({ prompt: 'hi', target: name }).url.startsWith(base));
    }
  });

  test('an unknown target is a throw, not a silent default', () => {
    assert.throws(() => buildLink({ prompt: 'hi', target: 'nope' }), TypeError);
  });

  test('folder and repeated file params ride along for cowork', () => {
    const { url } = buildLink({
      prompt: 'review these', target: 'cowork',
      folder: '/Users/t/project', files: ['a.md', 'b.md']
    });
    const q = new URL(url.replace('claude://', 'https://')).searchParams;
    assert.equal(q.get('folder'), '/Users/t/project');
    assert.deepEqual(q.getAll('file'), ['a.md', 'b.md']);
  });

  test('everything is URL-encoded', () => {
    const { url } = buildLink({ prompt: 'a b&c=d#e' });
    assert.ok(!url.includes('a b'), 'spaces must be encoded');
    const q = new URL(url.replace('claude://', 'https://')).searchParams;
    assert.equal(q.get('q'), 'a b&c=d#e', 'and must survive the round trip');
  });
});

describe('buildLink — the 13,500 character ceiling', () => {
  test('a prompt under the limit is untouched', () => {
    const prompt = 'x'.repeat(Q_LIMIT - 1);
    const res = buildLink({ prompt });
    assert.equal(res.truncated, false);
    assert.equal(res.dropped, 0);
  });

  test('exactly at the limit is not truncation', () => {
    const res = buildLink({ prompt: 'x'.repeat(Q_LIMIT) });
    assert.equal(res.truncated, false);
    assert.equal(res.dropped, 0);
  });

  test('over the limit reports how much was lost', () => {
    // Never silently clips: the caller is the only one who can decide whether
    // sending the first two thirds of a document is acceptable.
    const res = buildLink({ prompt: 'x'.repeat(Q_LIMIT + 500) });
    assert.equal(res.truncated, true);
    assert.equal(res.dropped, 500);

    const q = new URL(res.url.replace('claude://', 'https://')).searchParams;
    assert.equal(q.get('q').length, Q_LIMIT);
  });
});

describe('buildWebLink — PF-1', () => {
  test('matches whatever PF-1 is currently recorded as', () => {
    // OPEN-QUESTIONS PF-1 is unsettled: ?q= on the https form worked once, broke
    // around Oct 2025, and the issue was closed "not planned". The flag encodes
    // the current answer, and this test fails loudly if the flag is flipped
    // without the fallback behavior being revisited.
    const res = buildWebLink({ prompt: 'hello' });
    if (WEB_ACCEPTS_Q) {
      assert.equal(res.carriesPrompt, true);
      assert.ok(res.url.startsWith(WEB_FALLBACK + '?'));
    } else {
      assert.equal(res.carriesPrompt, false);
      assert.equal(res.url, WEB_FALLBACK, 'no q param until PF-1 says otherwise');
    }
  });
});
