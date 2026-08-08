/**
 * The sanctioned handoff. Documented by Anthropic; zero ToS risk; zero cost.
 * q truncates at ~14,000 chars — we enforce 13,500 and REPORT truncation
 * rather than silently clipping.
 *
 * This is the floor tier. Every other path in the package can be unavailable —
 * no key, no local model, no host permission — and this still works, which is
 * the property that lets the portfolio ship without an API key.
 */
import { config } from '../store/config.js';

export const Q_LIMIT = 13500;
export const TARGETS = {
  chat:   'claude://claude.ai/new',
  cowork: 'claude://cowork/new',
  code:   'claude://code/new'
};
export const WEB_FALLBACK = 'https://claude.ai/new';

/** How long to wait for the OS to hand the scheme to Claude Desktop. */
export const PROBE_MS = 1200;

const PROBE_KEY = 'deeplink.scheme';

/**
 * PF-1 (OPEN-QUESTIONS.md) is unsettled: it is not established that `?q=` still
 * works on the https form. It demonstrably worked once, broke around October
 * 2025, and the issue was closed "not planned". Until someone loads
 * https://claude.ai/new?q=hello in a profile without Claude Desktop and reports
 * back, the web fallback carries the payload on the clipboard and tells the user
 * to paste.
 *
 * Flip this to true when PF-1 settles in favour of the parameter, and the web
 * fallback becomes a real one-click path instead of a consolation prize.
 */
export const WEB_ACCEPTS_Q = false;

/**
 * Build the deep link. Truncation is reported, never silent: the caller knows
 * whether it is sending a document or the first two thirds of one, and only the
 * caller can decide whether that is acceptable.
 *
 * @param {{prompt:string, files?:string[], folder?:string,
 *          target?:'chat'|'cowork'|'code'}} opts
 * @returns {{url:string, truncated:boolean, dropped:number}}
 */
export function buildLink({ prompt, files, folder, target = 'chat' }) {
  if (!(target in TARGETS)) throw new TypeError(`unknown target "${target}"`);
  const text = String(prompt ?? '');
  const kept = text.slice(0, Q_LIMIT);
  const dropped = text.length - kept.length;

  const params = new URLSearchParams();
  params.set('q', kept);
  if (folder) params.set('folder', folder);
  for (const f of files ?? []) params.append('file', f);

  return { url: `${TARGETS[target]}?${params}`, truncated: dropped > 0, dropped };
}

/** The https equivalent, honouring PF-1. */
export function buildWebLink({ prompt }) {
  if (!WEB_ACCEPTS_Q) return { url: WEB_FALLBACK, carriesPrompt: false };
  const kept = String(prompt ?? '').slice(0, Q_LIMIT);
  return { url: `${WEB_FALLBACK}?${new URLSearchParams({ q: kept })}`, carriesPrompt: true };
}

/**
 * No reliable feature detection exists for a custom scheme: attempt navigation,
 * start a timer, and if the document never loses focus assume nothing handled
 * it. Cached, because asking twice means two failed navigations the user sees.
 *
 * Must run in a document — a service worker has no focus to lose. Callers in the
 * worker should read the cached answer via `schemeAvailability()` instead.
 *
 * @returns {Promise<boolean>}
 */
export async function probeDeepLink({ force = false } = {}) {
  if (typeof document === 'undefined') {
    throw new Error('probeDeepLink() needs a document — call it from the panel or options page');
  }
  if (!force) {
    const cached = await config.get(PROBE_KEY);
    if (cached === 'available') return true;
    if (cached === 'unavailable') return false;
  }

  const available = await new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onHide);
      resolve(v);
    };
    // Losing focus means something else took over — that is the handler opening.
    const onBlur = () => done(true);
    const onHide = () => { if (document.hidden) done(true); };

    window.addEventListener('blur', onBlur, { once: true });
    document.addEventListener('visibilitychange', onHide);
    setTimeout(() => done(false), PROBE_MS);

    location.href = `${TARGETS.chat}?${new URLSearchParams({ q: 'probe' })}`;
  });

  await config.set(PROBE_KEY, available ? 'available' : 'unavailable');
  return available;
}

/** Cached probe result without probing. 'unknown' until a document has tried. */
export async function schemeAvailability() {
  return (await config.get(PROBE_KEY)) ?? 'unknown';
}

/** Let the user override a wrong guess from the options page. */
export async function setSchemeAvailability(state) {
  if (!['available', 'unavailable', 'unknown'].includes(state)) {
    throw new TypeError(`unknown scheme state "${state}"`);
  }
  if (state === 'unknown') return config.set(PROBE_KEY, undefined);
  return config.set(PROBE_KEY, state);
}

/**
 * @param {{prompt:string, files?:string[], folder?:string,
 *          target?:'chat'|'cowork'|'code', openTab?:(url:string)=>Promise<any>}} opts
 * @returns {Promise<{opened:boolean, truncated:boolean, dropped:number,
 *                    via:'scheme'|'web'|'clipboard'}>}
 */
export async function openInClaude({ prompt, files, folder, target = 'chat', openTab }) {
  const { url, truncated, dropped } = buildLink({ prompt, files, folder, target });
  const open = openTab ?? (async (u) => chrome.tabs?.create
    ? chrome.tabs.create({ url: u })
    : (typeof window !== 'undefined' ? (window.location.href = u) : null));

  const state = await schemeAvailability();

  if (state !== 'unavailable') {
    try {
      await open(url);
      return { opened: true, truncated, dropped, via: 'scheme' };
    } catch { /* fall through to the web path */ }
  }

  const web = buildWebLink({ prompt });
  let via = 'web';

  if (!web.carriesPrompt) {
    // The prompt cannot ride the URL, so it rides the clipboard and the caller
    // tells the user to paste. Clipboard access needs a document and a gesture;
    // when that is not available the caller still gets the tab and the text.
    try {
      await navigator.clipboard.writeText(prompt);
      via = 'clipboard';
    } catch { /* leave via as 'web'; the caller shows the text to copy */ }
  }

  await open(web.url);
  return { opened: true, truncated, dropped, via };
}
