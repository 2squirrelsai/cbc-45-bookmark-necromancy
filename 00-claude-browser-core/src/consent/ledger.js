/**
 * Append-only transmission record. Nothing leaves without an entry.
 * Ring buffer in chrome.storage.local under 'cbc:ledger', 2000 entries.
 * Stores sha256(payload) — NEVER the payload. Storing content would recreate
 * the exact liability the ledger exists to disprove.
 *
 * The contract callers depend on:
 *
 *   const id = await ledger.record({...})   // BEFORE the fetch, always awaited
 *   ...
 *   await ledger.commit(id, 'sent')         // or 'failed'
 *
 * An entry that is never committed — because the worker died, the tab closed,
 * or the request hung — is swept to 'aborted' by an alarm. That is why record()
 * comes first: a crash mid-request has to leave a trace, and an entry written
 * after a successful response is a record of the requests that succeeded, which
 * is not the thing being claimed.
 */
export const LEDGER_KEY = 'cbc:ledger';
export const MAX_ENTRIES = 2000;

/** Uncommitted for longer than this and the request is presumed dead. */
export const STALE_MS = 60_000;

export const SWEEP_ALARM = 'cbc:ledger:sweep';

/** chrome.storage has no transactions, so writes are serialized in-process.
 *  Two contexts writing at once can still interleave; the ring buffer tolerates
 *  it (a lost entry, never a corrupt one) and there is no cross-context lock
 *  primitive in MV3 to do better. */
let queue = Promise.resolve();
const serialize = (fn) => (queue = queue.then(fn, fn));

const readAll = async () => (await chrome.storage.local.get(LEDGER_KEY))[LEDGER_KEY] ?? [];
const writeAll = (entries) => chrome.storage.local.set({ [LEDGER_KEY]: entries });

/** @param {unknown} payload @returns {Promise<string|null>} hex sha-256 */
async function hash(payload) {
  if (payload === undefined || payload === null) return null;
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const ledger = {
  /**
   * @param {{origin?:string, destination:string, tier:string, task:string,
   *          bytes?:number, payload?:unknown, blockIds?:string[]}} entry
   * @returns {Promise<string>} ledgerId — caller MUST commit() it
   */
  async record({ origin, destination, tier, task, bytes, payload, blockIds }) {
    const sha256 = await hash(payload);
    const id = crypto.randomUUID();
    const at = new Date().toISOString();

    await serialize(async () => {
      const entries = await readAll();
      entries.push({
        id,
        at,
        origin: origin ?? null,
        destination,
        tier,
        task,
        // Falling back to the hashed length keeps `bytes` honest when the caller
        // does not supply it, without keeping the payload around to measure.
        bytes: bytes ?? (typeof payload === 'string' ? payload.length : undefined) ?? null,
        sha256,
        blockIds: blockIds ?? null,
        outcome: null
      });
      // Ring buffer: oldest out first.
      await writeAll(entries.length > MAX_ENTRIES ? entries.slice(-MAX_ENTRIES) : entries);
    });

    return id;
  },

  /** @param {string} id @param {'sent'|'failed'|'aborted'} outcome */
  async commit(id, outcome) {
    if (!['sent', 'failed', 'aborted'].includes(outcome)) {
      throw new TypeError(`outcome must be sent, failed or aborted — got ${outcome}`);
    }
    await serialize(async () => {
      const entries = await readAll();
      const entry = entries.find((e) => e.id === id);
      if (!entry) return;                       // swept, or rolled out of the buffer
      if (entry.outcome) return;                // append-only: first close wins
      entry.outcome = outcome;
      entry.closedAt = new Date().toISOString();
      await writeAll(entries);
    });
  },

  /**
   * @param {{since?:string, limit?:number}} [q] `since` is an ISO timestamp
   * @returns {Promise<object[]>} newest last
   */
  async read({ since, limit } = {}) {
    const entries = await readAll();
    const filtered = since ? entries.filter((e) => e.at >= since) : entries;
    return limit ? filtered.slice(-limit) : filtered;
  },

  /**
   * The user's copy. This is the artifact that answers "what left my machine",
   * so it has to be readable without our UI in front of it.
   * @param {'json'|'csv'} [format]
   * @returns {Promise<string>}
   */
  async export(format = 'json') {
    const entries = await readAll();
    if (format === 'json') return JSON.stringify(entries, null, 2);
    if (format !== 'csv') throw new TypeError(`unknown export format "${format}"`);

    const cols = ['at', 'closedAt', 'origin', 'destination', 'tier', 'task', 'bytes', 'sha256', 'outcome'];
    const cell = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [cols.join(','), ...entries.map((e) => cols.map((c) => cell(e[c])).join(','))].join('\n');
  },

  /**
   * Close out entries that were never committed. Alarm-driven, because a
   * setTimeout in a service worker dies with the worker and these entries exist
   * precisely because something died.
   * @returns {Promise<number>} how many were swept
   */
  async sweep({ now = Date.now() } = {}) {
    let swept = 0;
    await serialize(async () => {
      const entries = await readAll();
      for (const e of entries) {
        if (!e.outcome && now - Date.parse(e.at) > STALE_MS) {
          e.outcome = 'aborted';
          e.closedAt = new Date(now).toISOString();
          swept++;
        }
      }
      if (swept) await writeAll(entries);
    });
    return swept;
  }
};

/**
 * Register the sweep alarm and its listener.
 *
 * Call this at the TOP LEVEL of the service worker entry, synchronously.
 * Chrome only re-attaches listeners that were registered during the worker's
 * initial evaluation, so calling it from inside an async function or a callback
 * means the sweep silently stops happening after the first termination.
 *
 * Not done at module load on purpose: an import with side effects fires
 * wherever the module is bundled, including contexts with no chrome.alarms.
 */
export function installSweep({ periodInMinutes = 1 } = {}) {
  if (!chrome?.alarms) return;
  chrome.alarms.create(SWEEP_ALARM, { periodInMinutes });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SWEEP_ALARM) ledger.sweep();
  });
}
