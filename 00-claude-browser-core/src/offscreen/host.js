/** One offscreen document per extension. Service-worker-side lifecycle manager.
 *  Messages FROM it reset the SW idle timer — the sanctioned keepalive.
 *  Do not add a heartbeat on top; Chrome's docs warn against fighting termination.
 */
export const REASONS = ['DOM_PARSER', 'DOM_SCRAPING', 'WORKERS', 'BLOBS'];

/** Apps name the pair `offscreen.html` / `offscreen.js` under `src/offscreen/`
 *  (see 01-cowork-dropbox). Pass `path` if yours differs. */
export const DEFAULT_PATH = 'src/offscreen/offscreen.html';

export const DEFAULT_JUSTIFICATION =
  'Parses captured page HTML, converts it to markdown, and holds the IndexedDB ' +
  'store and local-model sessions, none of which survive in a service worker.';

/**
 * In-flight creation, deduped.
 *
 * This is a service-worker global, which iron rule 1 forbids — but the rule is
 * "no *state* in globals", meaning nothing whose loss changes behavior. If the
 * worker dies mid-creation this resets to null and the next call re-checks
 * `getContexts()` and gets the right answer. The variable is a concurrency
 * latch, not a cache: two callers in the same worker lifetime must not both
 * call createDocument(), because the second throws.
 *
 * @type {Promise<void>|null}
 */
let creating = null;

/** @returns {Promise<boolean>} */
async function exists() {
  // getContexts is the supported check (Chrome 116+); clients.matchAll() was the
  // old workaround and reports the document before it is ready to receive.
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

/**
 * Create the offscreen document if it is not already there. Safe to call on
 * every message; the common path is one `getContexts()` round trip.
 *
 * @param {{path?:string, reasons?:string[], justification?:string}} [opts]
 * @returns {Promise<void>}
 */
export async function ensureOffscreen(opts = {}) {
  const {
    path = DEFAULT_PATH,
    reasons = REASONS,
    justification = DEFAULT_JUSTIFICATION
  } = opts;

  if (await exists()) return;
  if (creating) return creating;

  creating = chrome.offscreen
    .createDocument({ url: chrome.runtime.getURL(path), reasons, justification })
    .catch((err) => {
      // Another context won the race between our exists() check and this call.
      // That is success, not failure — there is exactly one document either way.
      if (/single offscreen document/i.test(String(err?.message ?? err))) return;
      throw err;
    })
    .finally(() => { creating = null; });

  return creating;
}

/**
 * Tear the document down. Rarely needed — Chrome reclaims it with the extension
 * — but tests and `chrome.runtime.onSuspend` handlers want it.
 * @returns {Promise<void>}
 */
export async function closeOffscreen() {
  if (!(await exists())) return;
  await chrome.offscreen.closeDocument();
}
