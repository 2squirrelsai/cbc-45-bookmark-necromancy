/**
 * consent/ledger.js, consent/gate.js, keys/vault.js — the trust layer.
 *
 * These three carry the portfolio's central claim: that nothing leaves the
 * machine unrecorded, that nothing leaves an origin the user has not agreed to,
 * and that the API key never reaches a context that could leak it. All three
 * are storage and fetch wrappers, both of which fake honestly, so all three get
 * real tests.
 *
 * Run: npm test
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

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
    async set(obj) { for (const [k, v] of Object.entries(obj)) mem.set(k, v); },
    async remove(k) { mem.delete(k); }
  };
}

let storage;
let fetchCalls;
let fetchImpl;

globalThis.chrome = { storage: { get local() { return storage; } }, runtime: {} };
globalThis.fetch = (...args) => { fetchCalls.push(args); return fetchImpl(...args); };
storage = fakeStorage();
fetchCalls = [];
fetchImpl = async () => ({ ok: true, status: 200 });

const { ledger, MAX_ENTRIES, STALE_MS } = await import('../src/consent/ledger.js');
const { gate, POLICY_VERSION } = await import('../src/consent/gate.js');
const { vault, KEY_NAME } = await import('../src/keys/vault.js');

const GOOD_KEY = 'sk-ant-api03-abcdefghijklmnop0123456789';

/** The real check is `self instanceof ServiceWorkerGlobalScope`; this satisfies
 *  it rather than stubbing the function that performs it. */
function asServiceWorker(on) {
  if (on) {
    class ServiceWorkerGlobalScope {}
    globalThis.ServiceWorkerGlobalScope = ServiceWorkerGlobalScope;
    globalThis.self = new ServiceWorkerGlobalScope();
  } else {
    delete globalThis.ServiceWorkerGlobalScope;
    delete globalThis.self;
  }
}

beforeEach(() => {
  storage = fakeStorage();
  fetchCalls = [];
  fetchImpl = async () => ({ ok: true, status: 200 });
  asServiceWorker(false);
});

describe('ledger — record before send', () => {
  test('record returns an id and leaves the entry open', async () => {
    const id = await ledger.record({ destination: 'api.anthropic.com', tier: 'cloud', task: 'summarize' });
    const [entry] = await ledger.read();
    assert.equal(entry.id, id);
    assert.equal(entry.outcome, null, 'a fresh entry is open until it is committed');
    assert.equal(entry.destination, 'api.anthropic.com');
  });

  test('commit closes it, and the first close wins', async () => {
    const id = await ledger.record({ destination: 'x', tier: 'cloud', task: 't' });
    await ledger.commit(id, 'sent');
    await ledger.commit(id, 'failed');
    const [entry] = await ledger.read();
    assert.equal(entry.outcome, 'sent', 'append-only: an entry is closed once');
    assert.ok(entry.closedAt);
  });

  test('rejects an outcome outside the three', async () => {
    const id = await ledger.record({ destination: 'x', tier: 'cloud', task: 't' });
    await assert.rejects(() => ledger.commit(id, 'ok'), TypeError);
  });

  test('committing an unknown id is a no-op, not a throw', async () => {
    await assert.doesNotReject(() => ledger.commit('no-such-id', 'sent'));
  });
});

describe('ledger — hashes, never payloads', () => {
  test('the payload is hashed and the payload itself is nowhere in storage', async () => {
    const secret = 'the quick brown fox jumped over the lazy dog, and it was witnessed';
    await ledger.record({ destination: 'x', tier: 'cloud', task: 't', payload: secret });

    const [entry] = await ledger.read();
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify([...storage.mem]).includes(secret),
      'storing the payload recreates the liability the ledger exists to disprove');
  });

  test('the same payload hashes the same way, a different one does not', async () => {
    await ledger.record({ destination: 'x', tier: 'cloud', task: 't', payload: 'alpha' });
    await ledger.record({ destination: 'x', tier: 'cloud', task: 't', payload: 'alpha' });
    await ledger.record({ destination: 'x', tier: 'cloud', task: 't', payload: 'beta' });
    const [a, b, c] = await ledger.read();
    assert.equal(a.sha256, b.sha256, 'a user must be able to verify what was sent');
    assert.notEqual(a.sha256, c.sha256);
  });

  test('no payload means no hash, not a hash of undefined', async () => {
    await ledger.record({ destination: 'deeplink', tier: 'handoff', task: 't' });
    const [entry] = await ledger.read();
    assert.equal(entry.sha256, null);
  });
});

describe('ledger — the ring buffer', () => {
  test(`holds at ${MAX_ENTRIES} and drops the oldest`, async () => {
    // Written directly: MAX_ENTRIES round trips through the hasher is a slow
    // test that proves the same thing as one over-full write.
    const overfull = Array.from({ length: MAX_ENTRIES + 50 }, (_, i) => ({
      id: `e${i}`, at: new Date(i).toISOString(), outcome: 'sent'
    }));
    storage.mem.set('cbc:ledger', overfull);

    await ledger.record({ destination: 'x', tier: 'cloud', task: 'newest' });
    const entries = await ledger.read();

    assert.equal(entries.length, MAX_ENTRIES);
    assert.equal(entries.at(-1).task, 'newest');
    assert.ok(!entries.some((e) => e.id === 'e0'), 'the oldest entries roll off');
  });
});

describe('ledger — sweeping abandoned entries', () => {
  test('an entry left open past the stale window becomes aborted', async () => {
    const id = await ledger.record({ destination: 'api.anthropic.com', tier: 'cloud', task: 'hung' });
    const swept = await ledger.sweep({ now: Date.now() + STALE_MS + 1 });

    assert.equal(swept, 1);
    const [entry] = await ledger.read();
    assert.equal(entry.outcome, 'aborted', 'a crash mid-request must still leave a trace');
  });

  test('a fresh open entry and an already-closed one are both left alone', async () => {
    const fresh = await ledger.record({ destination: 'x', tier: 'cloud', task: 'in-flight' });
    const done = await ledger.record({ destination: 'x', tier: 'cloud', task: 'finished' });
    await ledger.commit(done, 'sent');

    assert.equal(await ledger.sweep(), 0);
    const entries = await ledger.read();
    assert.equal(entries.find((e) => e.id === fresh).outcome, null);
    assert.equal(entries.find((e) => e.id === done).outcome, 'sent');
  });
});

describe('ledger — export', () => {
  test('csv escapes separators inside values', async () => {
    await ledger.record({ destination: 'x', tier: 'cloud', task: 'has,comma and "quotes"' });
    const csv = await ledger.export('csv');
    const [header, row] = csv.split('\n');
    assert.match(header, /^at,closedAt,origin,destination/);
    assert.match(row, /"has,comma and ""quotes"""/);
  });

  test('json round-trips', async () => {
    await ledger.record({ destination: 'x', tier: 'cloud', task: 't' });
    assert.equal(JSON.parse(await ledger.export()).length, 1);
  });

  test('rejects an unknown format rather than guessing', async () => {
    await assert.rejects(() => ledger.export('xml'), TypeError);
  });
});

describe('gate — first transfer per origin', () => {
  const DISCLOSURE = 'We will send the selected text to api.anthropic.com.';

  test('an ungranted origin is closed', async () => {
    assert.equal(await gate.check('https://example.com/a/page'), false);
  });

  test('a grant opens it, and covers the whole origin rather than the URL', async () => {
    await gate.grant('https://example.com/a/page', DISCLOSURE);
    assert.equal(await gate.check('https://example.com/somewhere/else'), true);
    assert.equal(await gate.check('https://other.example.com/'), false);
  });

  test('a grant must record what the user agreed to', async () => {
    await assert.rejects(() => gate.grant('https://example.com', ''), TypeError);
    await assert.rejects(() => gate.grant('https://example.com', undefined), TypeError);
  });

  test('revoke closes it again', async () => {
    await gate.grant('https://example.com', DISCLOSURE);
    await gate.revoke('https://example.com');
    assert.equal(await gate.check('https://example.com'), false);
  });

  test('the disclosure text is hashed, not stored', async () => {
    await gate.grant('https://example.com', DISCLOSURE);
    const raw = JSON.stringify([...storage.mem]);
    assert.ok(!raw.includes('api.anthropic.com'), 'the record keeps a hash, not the text');
    assert.match(JSON.parse(raw)[0][1]['https://example.com'].disclosureHash, /^[0-9a-f]{64}$/);
  });
});

describe('gate — re-prompting when the terms move', () => {
  const DISCLOSURE = 'We will send the selected text to api.anthropic.com.';

  test('a changed disclosure re-prompts', async () => {
    await gate.grant('https://example.com', DISCLOSURE);
    assert.equal(await gate.check('https://example.com', DISCLOSURE), true);
    assert.equal(
      await gate.check('https://example.com', DISCLOSURE + ' And also to a third party.'),
      false,
      'consent to one disclosure is not consent to a broader one'
    );
  });

  test('a policy version bump re-prompts', async () => {
    await gate.grant('https://example.com', DISCLOSURE);
    const all = storage.mem.get('cbc:consent');
    all['https://example.com'].policyVersion = 'some-older-version';
    storage.mem.set('cbc:consent', all);

    assert.equal(await gate.check('https://example.com'), false);
    assert.equal((await gate.inspect('https://example.com')).reason, 'policy-changed');
  });

  test('inspect distinguishes never-asked from terms-moved', async () => {
    assert.equal((await gate.inspect('https://nope.com')).reason, 'never');
    await gate.grant('https://example.com', DISCLOSURE);
    assert.equal((await gate.inspect('https://example.com', DISCLOSURE)).reason, 'granted');
    assert.equal((await gate.inspect('https://example.com', 'different')).reason, 'disclosure-changed');
  });

  test('grants are recorded against the current policy version', async () => {
    await gate.grant('https://example.com', DISCLOSURE);
    assert.equal(storage.mem.get('cbc:consent')['https://example.com'].policyVersion, POLICY_VERSION);
  });
});

describe('vault — the context guard', () => {
  test('get, set and clear all refuse outside a service worker', async () => {
    await assert.rejects(() => vault.get(), /service-worker only/);
    await assert.rejects(() => vault.set(GOOD_KEY), /service-worker only/);
    await assert.rejects(() => vault.clear(), /service-worker only/);
  });

  test('status is readable anywhere, because it reveals nothing', async () => {
    assert.equal(await vault.status(), 'absent');
    storage.mem.set(KEY_NAME, { key: GOOD_KEY, state: 'present' });
    assert.equal(await vault.status(), 'present');
  });

  test('a panel cannot reach the key even when one is stored', async () => {
    storage.mem.set(KEY_NAME, { key: GOOD_KEY, state: 'present' });
    await assert.rejects(() => vault.get(), /service-worker only/);
  });
});

describe('vault — storing a key', () => {
  beforeEach(() => asServiceWorker(true));

  // route/cloud.js owns every call to api.anthropic.com — verify.mjs check 6
  // enforces it — so the validator is injected rather than imported. An earlier
  // draft of vault.js did the ping itself and the verifier caught it.
  const validator = (verdict) => async () => verdict;

  test('stores a validated key and reports it present', async () => {
    assert.equal(await vault.set(GOOD_KEY, { validate: validator('valid') }), 'present');
    assert.equal(await vault.get(), GOOD_KEY);
    assert.equal(await vault.status(), 'present');
  });

  test('a rejected key is never written', async () => {
    await assert.rejects(() => vault.set(GOOD_KEY, { validate: validator('invalid') }), /rejected/);
    assert.equal(await vault.status(), 'absent');
    assert.equal(storage.mem.has(KEY_NAME), false);
  });

  test('a malformed key is refused before the validator is consulted', async () => {
    let called = false;
    await assert.rejects(
      () => vault.set('hunter2', { validate: async () => { called = true; return 'valid'; } }),
      /Anthropic API key/
    );
    assert.equal(called, false, 'a cheap format check saves a network round trip');
  });

  test('an unreachable API stores the key as unverified rather than losing it', async () => {
    // No host permission yet, or the wifi dropped. Refusing a good key because
    // the network blinked is a worse failure than an honest "unverified".
    assert.equal(await vault.set(GOOD_KEY, { validate: validator('unreachable') }), 'unverified');
    assert.equal(await vault.status(), 'unverified');
    assert.equal(await vault.get(), GOOD_KEY);
  });

  test('omitting the validator stores as unverified, never as present', async () => {
    // The dangerous default would be claiming a key works because nobody checked.
    assert.equal(await vault.set(GOOD_KEY), 'unverified');
  });

  test('vault itself performs no network I/O', async () => {
    await vault.set(GOOD_KEY, { validate: validator('valid') });
    await vault.revalidate({ validate: validator('valid') });
    assert.equal(fetchCalls.length, 0,
      'exactly one module in this package may call api.anthropic.com, and it is route/cloud.js');
  });

  test('the key is never written to storage.sync', async () => {
    await vault.set(GOOD_KEY, { validate: validator('valid') });
    assert.equal(globalThis.chrome.storage.sync, undefined,
      'the vault must not touch sync — it replicates to every signed-in profile');
  });

  test('clear removes it', async () => {
    await vault.set(GOOD_KEY, { validate: validator('valid') });
    await vault.clear();
    assert.equal(await vault.status(), 'absent');
  });

  test('markInvalid flags a revoked key without discarding it', async () => {
    await vault.set(GOOD_KEY, { validate: validator('valid') });
    await vault.markInvalid();
    assert.equal(await vault.status(), 'invalid');
    assert.equal(await vault.get(), GOOD_KEY, 'the user should see which key went bad');
  });

  test('revalidate downgrades a key the API has started rejecting', async () => {
    await vault.set(GOOD_KEY, { validate: validator('valid') });
    assert.equal(await vault.revalidate({ validate: validator('invalid') }), 'invalid');
    assert.equal(await vault.status(), 'invalid');
  });
});
