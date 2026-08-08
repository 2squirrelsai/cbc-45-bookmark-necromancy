/**
 * route/router.js — tier resolution.
 *
 * `resolveTier()` is already implemented and is the economic engine of the
 * portfolio: it decides, per task, whether work costs nothing (local), costs
 * money (cloud), or costs a user gesture (handoff). It had no tests. These are
 * the repo's first.
 *
 * The ladder under test, from TECH-SPEC §4 and the router.js docblock —
 * first match wins:
 *   1. quality:'triage' OR budget:'free'            -> local
 *   2. sensitivity:'high' without per-task consent  -> local, else handoff
 *   3. key + host permission + consent recorded     -> cloud
 *   4. otherwise                                    -> handoff  (the floor)
 *
 * Run: node --test 00-claude-browser-core/test/
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTier } from '../src/route/router.js';

/** Caps where every cloud precondition is satisfied. */
const FULL_CLOUD = {
  key: true, hostPermission: true, consent: true,
  localAvailable: true, perTaskConsent: false
};
/** Caps where nothing is available — the bare-install case. */
const NO_CAPS = {
  key: false, hostPermission: false, consent: false,
  localAvailable: false, perTaskConsent: false
};
/** A profile that trips no rule on its own. */
const PLAIN = { sensitivity: 'low', size: 1000, quality: 'draft', budget: 'metered' };

describe('rule 1 — triage and free budget pin to local', () => {
  test('quality:triage routes local', () => {
    assert.equal(resolveTier({ ...PLAIN, quality: 'triage' }, FULL_CLOUD), 'local');
  });

  test('budget:free routes local', () => {
    assert.equal(resolveTier({ ...PLAIN, budget: 'free' }, FULL_CLOUD), 'local');
  });

  test('rule 1 beats rule 3 — a fully provisioned cloud tier does not win a triage task', () => {
    // This is the margin guarantee: paying Anthropic for triage is the one
    // thing the router exists to prevent.
    assert.equal(resolveTier({ ...PLAIN, quality: 'triage' }, FULL_CLOUD), 'local');
    assert.notEqual(resolveTier({ ...PLAIN, budget: 'free' }, FULL_CLOUD), 'cloud');
  });
});

describe('rule 2 — high sensitivity never reaches cloud without per-task consent', () => {
  test('high sensitivity + local available -> local', () => {
    assert.equal(
      resolveTier({ ...PLAIN, sensitivity: 'high' }, { ...FULL_CLOUD, localAvailable: true }),
      'local'
    );
  });

  test('high sensitivity + no local model -> handoff, NOT cloud', () => {
    // The load-bearing assertion in this file. Every cloud precondition is
    // satisfied and the answer is still not 'cloud'.
    assert.equal(
      resolveTier({ ...PLAIN, sensitivity: 'high' }, { ...FULL_CLOUD, localAvailable: false }),
      'handoff'
    );
  });

  test('per-task consent releases the hold and cloud becomes reachable', () => {
    assert.equal(
      resolveTier({ ...PLAIN, sensitivity: 'high' }, { ...FULL_CLOUD, perTaskConsent: true }),
      'cloud'
    );
  });
});

describe('rule 3 — cloud requires all three preconditions', () => {
  test('key + host permission + consent -> cloud', () => {
    assert.equal(resolveTier(PLAIN, FULL_CLOUD), 'cloud');
  });

  for (const missing of ['key', 'hostPermission', 'consent']) {
    test(`missing ${missing} falls through to handoff`, () => {
      assert.equal(resolveTier(PLAIN, { ...FULL_CLOUD, [missing]: false }), 'handoff');
    });
  }
});

describe('rule 4 — handoff is the floor', () => {
  test('no capabilities at all -> handoff', () => {
    assert.equal(resolveTier(PLAIN, NO_CAPS), 'handoff');
  });

  test('the three DoD scenarios from TECH-SPEC §11', () => {
    // "Router selects local for a triage profile with no key present,
    //  cloud with a key and consent, handoff with neither."
    // No key is not the same condition as no local model, so the first scenario
    // is stated with the local tier actually present.
    assert.equal(
      resolveTier({ ...PLAIN, quality: 'triage' }, { ...NO_CAPS, localAvailable: true }),
      'local'
    );
    assert.equal(resolveTier(PLAIN, FULL_CLOUD), 'cloud');
    assert.equal(resolveTier(PLAIN, NO_CAPS), 'handoff');
  });

  test('every ladder branch terminates in a known tier', () => {
    const tiers = new Set(['local', 'cloud', 'handoff']);
    for (const quality of ['triage', 'draft', 'final']) {
      for (const budget of ['free', 'metered']) {
        for (const sensitivity of ['low', 'high']) {
          for (const caps of [NO_CAPS, FULL_CLOUD, { ...FULL_CLOUD, localAvailable: false }]) {
            const got = resolveTier({ quality, budget, sensitivity, size: 1 }, caps);
            assert.ok(tiers.has(got), `unknown tier ${got}`);
          }
        }
      }
    }
  });
});

describe('rule 1 degrades instead of dead-ending', () => {
  // Found while writing these tests and fixed in stage 4: rule 1 used to return
  // 'local' without checking caps.localAvailable, while rule 2 checked it. A
  // triage task on a device without Gemini Nano therefore resolved to a tier
  // that cannot run — against CC-HANDOFF's standing rule that every code path
  // must terminate in something useful with no API key, no local model and no
  // host permission.
  test('falls through to cloud when local is missing but cloud is reachable', () => {
    assert.equal(
      resolveTier({ ...PLAIN, quality: 'triage' }, { ...FULL_CLOUD, localAvailable: false }),
      'cloud'
    );
  });

  test('falls all the way to handoff when nothing else is available', () => {
    assert.equal(
      resolveTier({ ...PLAIN, quality: 'triage' }, { ...NO_CAPS, localAvailable: false }),
      'handoff'
    );
    assert.equal(
      resolveTier({ ...PLAIN, budget: 'free' }, { ...NO_CAPS, localAvailable: false }),
      'handoff'
    );
  });

  test('still prefers local whenever local is actually there', () => {
    // The margin guarantee has to survive the fix: a free or triage task with a
    // working local model must not reach for the paid tier.
    assert.equal(
      resolveTier({ ...PLAIN, quality: 'triage' }, { ...FULL_CLOUD, localAvailable: true }),
      'local'
    );
  });
});

