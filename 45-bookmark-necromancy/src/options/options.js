const $ = (s) => document.querySelector(s);
chrome.storage.local.get('livenessEnabled').then((c) => {
  if (c.livenessEnabled !== undefined) $('#liveness').checked = c.livenessEnabled;
});
$('#liveness').addEventListener('change', (e) =>
  chrome.storage.local.set({ livenessEnabled: e.target.checked }));
