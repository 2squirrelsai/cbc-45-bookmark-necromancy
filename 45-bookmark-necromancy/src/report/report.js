/** Full tab, designed to be screenshotted. TECH-SPEC §6.
 *  Liveness is opt-in, stoppable, and its absence doesn't block the report. */
const $ = (s) => document.querySelector(s);
const send = (kind, payload) =>
  chrome.runtime.sendMessage({ v: 1, kind, reqId: crypto.randomUUID(), payload });
$('#liveness').addEventListener('click', () => send('bn.liveness'));
$('#stop').addEventListener('click', () => send('bn.stop'));
send('bn.excavate').then((r) => {
  $('#headline').textContent = r?.ok ? '' : `Not implemented yet — ${r?.error ?? ''}`;
});
