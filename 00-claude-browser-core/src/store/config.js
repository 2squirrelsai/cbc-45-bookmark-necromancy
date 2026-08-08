/** Config in storage.local. storage.sync caps at 100KB total / 8KB per item —
 *  config only, never content, never credentials.
 *
 *  Available in every extension context (service worker, panel, options,
 *  offscreen), because chrome.storage.local is. Values are namespaced under
 *  `cbc:cfg:` so a host app's own storage keys and ours cannot collide, and so
 *  `all()` can return our config without sweeping up the ledger or the vault.
 */
const PREFIX = 'cbc:cfg:';

/** storage.local has no per-item ceiling, but config that outgrows storage.sync's
 *  8KB is content wearing a config hat, and content belongs in IndexedDB. The
 *  guard is here rather than in a comment because the failure it prevents shows
 *  up much later, in an app that tried to sync. */
export const MAX_ITEM_BYTES = 8192;

const encoder = new TextEncoder();

/** @param {string} k @returns {string} */
const scope = (k) => {
  if (typeof k !== 'string' || !k) throw new TypeError('config key must be a non-empty string');
  return PREFIX + k;
};

export const config = {
  /**
   * @template T
   * @param {string} k
   * @param {T} [fallback] returned when the key was never set
   * @returns {Promise<T>}
   */
  async get(k, fallback) {
    const key = scope(k);
    const got = await chrome.storage.local.get(key);
    return key in got ? got[key] : fallback;
  },

  /**
   * @param {string} k
   * @param {unknown} v must be structured-cloneable and under MAX_ITEM_BYTES
   * @returns {Promise<void>}
   */
  async set(k, v) {
    const key = scope(k);
    const bytes = encoder.encode(JSON.stringify(v ?? null)).length;
    if (bytes > MAX_ITEM_BYTES) {
      throw new RangeError(
        `config value "${k}" is ${bytes} bytes, over the ${MAX_ITEM_BYTES}-byte limit. ` +
        `Config is for settings; put content in db (store/db.js).`
      );
    }
    await chrome.storage.local.set({ [key]: v });
  },

  /**
   * Every config key this package owns, unprefixed. Does not touch the ledger,
   * the vault, or anything the host app stores under its own keys.
   * @returns {Promise<Record<string, unknown>>}
   */
  async all() {
    const everything = await chrome.storage.local.get(null);
    const out = {};
    for (const [k, v] of Object.entries(everything)) {
      if (k.startsWith(PREFIX)) out[k.slice(PREFIX.length)] = v;
    }
    return out;
  }
};

export { db } from './db.js';
