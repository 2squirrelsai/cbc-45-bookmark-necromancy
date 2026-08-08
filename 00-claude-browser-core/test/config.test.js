/**
 * store/config.js — namespaced config over chrome.storage.local, and the
 * client-side guard in store/db.js.
 *
 * Both are thin wrappers over a storage API that fakes cleanly, so they get
 * real unit tests. The IndexedDB half of db.js does not: it needs a live
 * IndexedDB, and faking one means either a dependency (the package is
 * zero-dependency by policy) or a hand-rolled fake elaborate enough to have its
 * own bugs. It is verified in the browser instead — see BUILD-PLAN stage 1.
 *
 * Run: npm test
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

/** Minimal chrome.storage.local: enough of the real contract to be honest. */
function fakeStorage() {
  const mem = new Map();
  return {
    mem,
    async get(keys) {
      if (keys === null || keys === undefined) return Object.fromEntries(mem);
      const wanted = typeof keys === 'string' ? [keys] : keys;
      const out = {};
      for (const k of wanted) if (mem.has(k)) out[k] = mem.get(k);
      return out;
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) mem.set(k, v); }
  };
}

let storage;
globalThis.chrome = { storage: { get local() { return storage; } }, runtime: {} };
storage = fakeStorage();

const { config, MAX_ITEM_BYTES } = await import('../src/store/config.js');
const { db } = await import('../src/store/db.js');

beforeEach(() => { storage = fakeStorage(); delete globalThis.__CBC_OFFSCREEN__; });

describe('config — round trip', () => {
  test('get returns the fallback for a key that was never set', async () => {
    assert.equal(await config.get('theme', 'system'), 'system');
  });

  test('set then get round-trips objects', async () => {
    await config.set('route', { tier: 'local', pinned: true });
    assert.deepEqual(await config.get('route'), { tier: 'local', pinned: true });
  });

  test('a stored falsy value wins over the fallback', async () => {
    // The bug this prevents: `stored ?? fallback` would hand back `true` here,
    // and a user who turned a feature off would find it back on.
    await config.set('telemetry', false);
    assert.equal(await config.get('telemetry', true), false);

    await config.set('retries', 0);
    assert.equal(await config.get('retries', 3), 0);

    await config.set('label', '');
    assert.equal(await config.get('label', 'unnamed'), '');
  });
});

describe('config — namespacing', () => {
  test('keys are written under the cbc:cfg: prefix', async () => {
    await config.set('theme', 'dark');
    assert.deepEqual([...storage.mem.keys()], ['cbc:cfg:theme']);
  });

  test('all() strips the prefix and ignores everything else in storage', async () => {
    // The ledger and the vault live in the same storage area under their own
    // keys. Config must not surface them — the vault key in particular must
    // never reach a panel or options page.
    storage.mem.set('cbc:ledger', [{ id: 'x' }]);
    storage.mem.set('cbc:anthropic_key', 'sk-ant-SHOULD-NOT-LEAK');
    storage.mem.set('someHostAppKey', 1);
    await config.set('theme', 'dark');
    await config.set('lastUsed', 'cowork');

    const all = await config.all();
    assert.deepEqual(all, { theme: 'dark', lastUsed: 'cowork' });
    assert.ok(!JSON.stringify(all).includes('sk-ant-'));
  });

  test('rejects a non-string or empty key', async () => {
    await assert.rejects(() => config.set('', 1), TypeError);
    await assert.rejects(() => config.set(null, 1), TypeError);
    await assert.rejects(() => config.get(42), TypeError);
  });
});

describe('config — the 8KB guard', () => {
  test('accepts a value exactly at the limit', async () => {
    const atLimit = 'x'.repeat(MAX_ITEM_BYTES - 2);          // + 2 JSON quotes
    await config.set('big', atLimit);
    assert.equal((await config.get('big')).length, MAX_ITEM_BYTES - 2);
  });

  test('rejects one byte over, and says where the data belongs', async () => {
    const overLimit = 'x'.repeat(MAX_ITEM_BYTES - 1);
    await assert.rejects(
      () => config.set('big', overLimit),
      (err) => {
        assert.ok(err instanceof RangeError);
        assert.match(err.message, /db/, 'the error should point at store/db.js');
        return true;
      }
    );
  });

  test('nothing is written when the guard trips', async () => {
    await config.set('keep', 'me');
    await assert.rejects(() => config.set('big', 'x'.repeat(MAX_ITEM_BYTES * 2)));
    assert.deepEqual([...storage.mem.keys()], ['cbc:cfg:keep']);
  });
});

describe('db client — offscreen self-call guard', () => {
  test('refuses a call made from inside the offscreen document', async () => {
    // Without this, the offscreen document would sendMessage to itself, get no
    // responder, and hang until the caller gave up.
    globalThis.__CBC_OFFSCREEN__ = true;
    await assert.rejects(() => db.put('captures', { id: 1 }), /dbHandler/);
    await assert.rejects(() => db.get('captures', 1), /dbHandler/);
    await assert.rejects(() => db.query('captures'), /dbHandler/);
  });

  test('the guard is off in a normal context', async () => {
    // Not asserting success — there is no offscreen document here. Asserting
    // that it fails for a different reason than the guard.
    await assert.rejects(
      () => db.put('captures', { id: 1 }),
      (err) => (assert.doesNotMatch(err.message, /dbHandler/), true)
    );
  });
});
