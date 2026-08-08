/** IndexedDB for the excavation, and report/export generation. */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.v !== 1) return;
  Promise.reject(new Error('not implemented — TECH-SPEC §2')).then(
    (r) => sendResponse({ ok: true, result: r }),
    (e) => sendResponse({ ok: false, error: String(e.message) }));
  return true;
});
