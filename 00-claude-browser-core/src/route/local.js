/** Chrome built-in AI. Feature-detect at CALL time, never at module load.
 *
 *  Availability changes between sessions and by device: the model downloads in
 *  the background, and a check cached at import time reports whatever was true
 *  the first time the worker woke up. That is how a feature that works on the
 *  developer's machine is permanently unavailable on everyone else's.
 *
 *  What local is for: relevance triage, classification, chunk ranking, PII
 *  detection ahead of a cloud call, verb-menu generation, feed filtering. Cheap,
 *  private, high-frequency. It costs nothing, so anything it can do, it should.
 */
import { ensureOffscreen } from '../offscreen/host.js';
import { envelope } from '../msg.js';

/** Stable in extensions since Chrome 138. Writer/Rewriter/Proofreader are behind
 *  trials (OPEN-QUESTIONS S-9) and are probed, never assumed. */
export const SURFACES = ['LanguageModel', 'Summarizer', 'Translator', 'LanguageDetector'];

export async function localAvailable(surface = 'LanguageModel') {
  const api = globalThis[surface];
  if (!api?.availability) return false;
  try {
    return (await api.availability()) === 'available';
  } catch {
    return false;
  }
}

/** Which surfaces this device actually has, right now. */
export async function localCapabilities() {
  const out = {};
  await Promise.all(SURFACES.map(async (s) => { out[s] = await localAvailable(s); }));
  return out;
}

// ── offscreen-side implementation ───────────────────────────────────────────

/**
 * Sessions are expensive to create and cheap to reuse, so one is kept per task
 * type — in the offscreen document, never in a service-worker global, because a
 * global holding a session is a global whose loss silently changes behavior.
 * @type {Map<string, any>}
 */
const sessions = new Map();

async function sessionFor(task, system) {
  const cached = sessions.get(task);
  if (cached) return cached;
  const session = await globalThis.LanguageModel.create(
    system ? { initialPrompts: [{ role: 'system', content: system }] } : {}
  );
  sessions.set(task, session);
  return session;
}

/** Offscreen-side handler for the 'local.run' message kind. */
export async function localHandler({ task, system, input, surface = 'LanguageModel' }) {
  if (!(await localAvailable(surface))) {
    throw new Error(`${surface} is not available on this device`);
  }

  if (surface === 'Summarizer') {
    const summarizer = await globalThis.Summarizer.create();
    try { return await summarizer.summarize(String(input)); }
    finally { summarizer.destroy?.(); }
  }

  const session = await sessionFor(task, system);
  try {
    return await session.prompt(typeof input === 'string' ? input : JSON.stringify(input));
  } catch (err) {
    // A poisoned session stays poisoned; drop it so the next call rebuilds.
    sessions.delete(task);
    session.destroy?.();
    throw err;
  }
}

/** Release every cached session. Wire to chrome.runtime.onSuspend. */
export function destroyLocalSessions() {
  for (const s of sessions.values()) s.destroy?.();
  sessions.clear();
}

// ── client ──────────────────────────────────────────────────────────────────

/**
 * @param {{task:string, system?:string, input:any, surface?:string}} req
 * @returns {Promise<string>}
 */
export async function runLocal(req) {
  if (globalThis.__CBC_OFFSCREEN__) return localHandler(req);

  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage(envelope('local.run', req));
  if (!res) throw new Error('offscreen document did not respond to local.run');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}
