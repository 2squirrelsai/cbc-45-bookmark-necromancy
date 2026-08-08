/** Six-stage pipeline. TECH-SPEC §2. Stages 1–4 and 6 make ZERO network requests —
 *  the whole report is available offline; liveness only adds dead/recovered counts. */
export const MIN_BOOKMARKS = 50;
export function onInstalled({ reason }) {
  if (reason === 'install') chrome.storage.local.set({ livenessEnabled: false });
}
export async function onAction() {
  await chrome.tabs.create({ url: chrome.runtime.getURL('src/report/report.html') });
}
/** Strips utm_*, fragments and session ids before comparison. */
export function canonicalize(url) { throw new Error('not implemented — TECH-SPEC §2'); }
export const handlers = (msg, sender, sendResponse) => {
  if (msg?.v !== 1) return;
  const run = async () => {
    switch (msg.kind) {
      case 'bn.excavate': throw new Error('not implemented — TECH-SPEC §2');
      case 'bn.liveness': throw new Error('not implemented — TECH-SPEC §5');
      case 'bn.stop':     throw new Error('not implemented — TECH-SPEC §5');
      case 'bn.export':   throw new Error('not implemented — TECH-SPEC §6');
      default: return null;
    }
  };
  run().then((r) => sendResponse({ ok: true, result: r }),
             (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
  return true;
};
