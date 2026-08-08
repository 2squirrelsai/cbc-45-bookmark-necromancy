/** Versioned message envelope. One protocol for 28 apps. */
export const PROTOCOL = 1;

/** @returns {{v:number, kind:string, reqId:string, payload:any}} */
export const envelope = (kind, payload) => ({
  v: PROTOCOL, kind, reqId: crypto.randomUUID(), payload
});

/**
 * Produces the ONLY correct onMessage listener shape.
 * Synchronous, returns true, never async. See gotchas 6 and 7.
 * @param {Record<string, (payload:any, sender:chrome.runtime.MessageSender)=>Promise<any>>} handlers
 */
export function createListener(handlers) {
  return (msg, sender, sendResponse) => {
    if (msg?.v !== PROTOCOL) return;          // not ours — let other listeners answer
    const h = handlers[msg.kind];
    if (!h) return;
    Promise.resolve(h(msg.payload, sender)).then(
      (result) => sendResponse({ ok: true, result }),
      (err)    => sendResponse({ ok: false, error: String(err?.message ?? err) })
    );
    return true;                              // keeps the channel open for the async reply
  };
}
