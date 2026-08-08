/** IndexedDB, hosted in the offscreen document. Anything substantial lives here:
 *  captures, embeddings, session snapshots. Never storage.sync.
 *
 *  Two halves in one file, because TECH-SPEC §1 puts one file here:
 *
 *    `db`         the client. Callable from the service worker, panel or options
 *                 page; round-trips to the offscreen document over runtime
 *                 messaging, because IndexedDB is not available in a service
 *                 worker's lifetime in any way you would want to rely on.
 *    `dbHandler`  the implementation. Imported by offscreen/document.js and
 *                 wired to the 'db.query' message kind. Never imported by an app.
 *
 *  The service worker can die between `put` and `get`; that is exactly why the
 *  data is here and not in a worker global.
 */
import { ensureOffscreen } from '../offscreen/host.js';
import { envelope } from '../msg.js';

export const DB_NAME = 'cbc';

/** Bump when STORES changes. IndexedDB creates object stores only inside an
 *  upgrade transaction, so a store added without a version bump does not exist
 *  for any profile that already opened the database. */
export const DB_VERSION = 1;

/** Adding a store means bumping DB_VERSION. Both, together, or neither works. */
export const STORES = ['captures', 'embeddings', 'snapshots'];

/** getAll with no ceiling is how a panel ends up rendering 40,000 rows. Callers
 *  that genuinely want everything pass an explicit limit. */
export const DEFAULT_QUERY_LIMIT = 200;

// ── client ──────────────────────────────────────────────────────────────────

const assertNotOffscreen = (op) => {
  if (globalThis.__CBC_OFFSCREEN__) {
    throw new Error(
      `db.${op}() was called inside the offscreen document, which would message ` +
      `itself and hang. Use dbHandler({op}) directly there.`
    );
  }
};

/** @param {{op:string, store:string, rec?:any, id?:any, q?:any}} payload */
async function call(payload) {
  assertNotOffscreen(payload.op);
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage(envelope('db.query', payload));
  if (!res) throw new Error('offscreen document did not respond to db.query');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

export const db = {
  /** @param {string} store @param {object} rec must carry an `id` @returns {Promise<IDBValidKey>} */
  async put(store, rec) { return call({ op: 'put', store, rec }); },

  /** @param {string} store @param {IDBValidKey} id @returns {Promise<any|undefined>} */
  async get(store, id) { return call({ op: 'get', store, id }); },

  /**
   * @param {string} store
   * @param {{limit?:number, since?:string}} [q] `since` filters on the record's
   *   ISO `at` field, which every record this package writes carries.
   * @returns {Promise<any[]>}
   */
  async query(store, q) { return call({ op: 'query', store, q }); },

  /** @param {string} store @param {IDBValidKey} id @returns {Promise<void>} */
  async delete(store, id) { return call({ op: 'delete', store, id }); }
};

// ── implementation (offscreen document only) ────────────────────────────────

/** @type {Promise<IDBDatabase>|null} */
let opening = null;

function openDb() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const idb = req.result;
      for (const name of STORES) {
        if (!idb.objectStoreNames.contains(name)) idb.createObjectStore(name, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      // A second tab opening a newer version blocks us; close so it can proceed
      // rather than deadlocking both.
      req.result.onversionchange = () => { req.result.close(); opening = null; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error(`${DB_NAME} upgrade blocked by another context`));
  }).catch((err) => { opening = null; throw err; });
  return opening;
}

const assertStore = (store) => {
  if (!STORES.includes(store)) {
    throw new Error(`unknown store "${store}" — add it to STORES and bump DB_VERSION`);
  }
};

/** @param {IDBRequest} req */
const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/**
 * The offscreen-side handler for the 'db.query' message kind.
 * @param {{op:string, store:string, rec?:any, id?:any, q?:any}} payload
 */
export async function dbHandler({ op, store, rec, id, q }) {
  assertStore(store);
  const idb = await openDb();

  if (op === 'put') {
    if (!rec || rec.id === undefined) throw new TypeError('db.put requires a record with an id');
    const tx = idb.transaction(store, 'readwrite');
    const done = wrap(tx.objectStore(store).put(rec));
    return done;
  }

  if (op === 'get') {
    return wrap(idb.transaction(store, 'readonly').objectStore(store).get(id));
  }

  if (op === 'delete') {
    await wrap(idb.transaction(store, 'readwrite').objectStore(store).delete(id));
    return;
  }

  if (op === 'query') {
    const { limit = DEFAULT_QUERY_LIMIT, since } = q ?? {};
    const all = await wrap(idb.transaction(store, 'readonly').objectStore(store).getAll());
    // No secondary indexes yet: adding one without a caller that needs it is a
    // guess about access patterns, and it costs a version bump to change.
    const filtered = since ? all.filter((r) => r?.at && r.at >= since) : all;
    return filtered.slice(0, limit);
  }

  throw new Error(`unknown db op "${op}"`);
}
