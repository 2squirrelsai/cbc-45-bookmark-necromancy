/**
 * BYOK. SERVICE WORKER ONLY.
 * - chrome.storage.local only. NEVER storage.sync (replicates to every profile).
 * - Never returned to a content script, panel, or options page.
 * - storage.local is NOT encrypted. The options page says so in plain language.
 *
 * The options page writes and reads status; it never reads the key back. That
 * asymmetry is the whole design: a page that can display the key is a page that
 * can leak it, and every context except the service worker is reachable by
 * something we do not control.
 */
export const KEY_NAME = 'cbc:anthropic_key';

/** Anthropic key prefix. A cheap format check is worth one avoided round trip. */
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{16,}$/;

/**
 * True only inside an extension service worker. The offscreen document, the
 * panel, the options page and every content script are Windows and fail this.
 */
export const inServiceWorker = () =>
  typeof ServiceWorkerGlobalScope !== 'undefined' &&
  typeof self !== 'undefined' &&
  self instanceof ServiceWorkerGlobalScope;

const assertServiceWorker = (op) => {
  if (!inServiceWorker()) {
    throw new Error(
      `vault.${op}() is service-worker only. Reaching the key from a panel, ` +
      `options page or content script is the leak this module exists to prevent.`
    );
  }
};

/** @returns {Promise<{key?:string, verifiedAt?:string, state?:string}>} */
async function readRecord() {
  const got = await chrome.storage.local.get(KEY_NAME);
  return got[KEY_NAME] ?? {};
}

export const vault = {
  /**
   * Validate, then store. A key the API rejects is never written.
   *
   * `validate` is route/cloud.js's validateKey. It is INJECTED rather than
   * imported, because exactly one module in this package may name or call
   * api.anthropic.com and that module is route/cloud.js — verify.mjs check 6
   * enforces it, and the enforcement is the point. An earlier draft of this file
   * did the ping here and the verifier caught it.
   *
   * Omitting `validate` stores the key as 'unverified' rather than silently
   * claiming it works.
   *
   * Requires the api.anthropic.com host permission, which must be requested
   * from the options page first — chrome.permissions.request() needs a user
   * gesture and a document, neither of which exists here.
   *
   * @param {string} key
   * @param {{validate?:(key:string, o?:object)=>Promise<'valid'|'invalid'|'unreachable'>,
   *          signal?:AbortSignal}} [opts]
   * @returns {Promise<'present'|'unverified'>}
   */
  async set(key, { validate, signal } = {}) {
    assertServiceWorker('set');
    if (typeof key !== 'string' || !KEY_SHAPE.test(key.trim())) {
      throw new Error('that does not look like an Anthropic API key (expected sk-ant-…)');
    }
    const trimmed = key.trim();
    const verdict = validate ? await validate(trimmed, { signal }) : 'unreachable';
    if (verdict === 'invalid') throw new Error('the API rejected that key');

    const state = verdict === 'valid' ? 'present' : 'unverified';
    await chrome.storage.local.set({
      [KEY_NAME]: { key: trimmed, verifiedAt: new Date().toISOString(), state }
    });
    return state;
  },

  /**
   * @returns {Promise<string|null>}
   * @throws outside a service-worker context
   */
  async get() {
    assertServiceWorker('get');
    return (await readRecord()).key ?? null;
  },

  async clear() {
    assertServiceWorker('clear');
    await chrome.storage.local.remove(KEY_NAME);
  },

  /**
   * Safe to call from anywhere — it reveals whether a key exists, never what it
   * is. This is what the options page renders.
   * @returns {Promise<'absent'|'present'|'invalid'|'unverified'>}
   */
  async status() {
    const rec = await readRecord();
    if (!rec.key) return 'absent';
    return rec.state ?? 'unverified';
  },

  /**
   * Flag a stored key as rejected. route/cloud.js calls this on a 401 so the
   * user finds out from the options page instead of from silent failures.
   */
  async markInvalid() {
    const rec = await readRecord();
    if (!rec.key) return;
    await chrome.storage.local.set({ [KEY_NAME]: { ...rec, state: 'invalid' } });
  },

  /** Re-check the stored key. Same injection rule as set(). */
  async revalidate({ validate, signal } = {}) {
    assertServiceWorker('revalidate');
    const rec = await readRecord();
    if (!rec.key) return 'absent';
    if (!validate) return rec.state ?? 'unverified';
    const verdict = await validate(rec.key, { signal });
    const state = verdict === 'valid' ? 'present' : verdict === 'invalid' ? 'invalid' : 'unverified';
    await chrome.storage.local.set({ [KEY_NAME]: { ...rec, state, verifiedAt: new Date().toISOString() } });
    return state;
  }
};
