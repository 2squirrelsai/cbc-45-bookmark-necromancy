/**
 * Anthropic Messages API. SERVICE WORKER ONLY — verify.mjs check 6 enforces this.
 * Content scripts are same-origin bound and will fail.
 *
 * This is the ONLY module in @cbc/core permitted to name or call
 * api.anthropic.com. keys/vault.js validates through the injected `validateKey`
 * below rather than fetching itself, for exactly that reason.
 *
 * Required behaviors (TECH-SPEC §4):
 *   - cache_control:{type:'ephemeral'} on the system block (0.1x reads, no ITPM cost)
 *   - claude-haiku-4-5 default; Sonnet only when quality==='final'
 *   - AbortSignal on every call (a 30s unresolved fetch kills the worker)
 *   - honor retry-after on 429, never loop
 *   - ledger.record() awaited BEFORE fetch, never after
 */
import { ledger } from '../consent/ledger.js';
import { vault } from '../keys/vault.js';

export const API = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2023-06-01';

export const MODELS = { triage: 'claude-haiku-4-5', draft: 'claude-haiku-4-5', final: 'claude-sonnet-5' };

/** A request that has not resolved in this long has already cost us the worker. */
export const DEFAULT_TIMEOUT_MS = 25_000;

const headers = (key) => ({
  'x-api-key': key,
  'anthropic-version': API_VERSION,
  'content-type': 'application/json'
});

/** Raised for a non-2xx response so callers can branch without parsing strings. */
export class CloudError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.name = 'CloudError';
    this.status = status;
    this.retryAfter = retryAfter ?? null;
  }
}

/**
 * One-token round trip, used by keys/vault.js to validate a key before storing.
 *
 * Three outcomes, deliberately: refusing to store a good key because the
 * network blinked is a worse failure than storing it as unverified, and a 429
 * proves the key is real.
 *
 * @param {string} key
 * @returns {Promise<'valid'|'invalid'|'unreachable'>}
 */
export async function validateKey(key, { signal } = {}) {
  let res;
  try {
    res = await fetch(API, {
      method: 'POST',
      signal,
      headers: headers(key),
      body: JSON.stringify({
        model: MODELS.triage,
        max_tokens: 1,
        messages: [{ role: 'user', content: '.' }]
      })
    });
  } catch {
    return 'unreachable';                      // no host permission, offline, DNS
  }
  if (res.status === 401 || res.status === 403) return 'invalid';
  if (res.ok || res.status === 429 || res.status >= 500) return 'valid';
  return 'unreachable';
}

/**
 * @param {{task:string, system:string, messages:object[], quality?:string,
 *          origin?:string, blockIds?:string[], maxTokens?:number,
 *          signal?:AbortSignal, schema?:object}} req
 * @returns {Promise<{output:string, usage:object, model:string, ledgerId:string}>}
 */
export async function runCloud({
  task, system, messages, quality = 'draft', origin, blockIds,
  maxTokens = 1024, signal, schema
}) {
  const key = await vault.get();
  if (!key) throw new CloudError(0, 'no API key configured');

  const model = quality === 'final' ? MODELS.final : MODELS.draft;

  const body = {
    model,
    max_tokens: maxTokens,
    // Cached reads bill at 0.1x and do not count against the input-tokens-
    // per-minute limit. Every repeated system prompt in this portfolio is marked.
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages
  };
  if (schema) {
    body.tools = [{ name: 'respond', description: 'Return the result.', input_schema: schema }];
    body.tool_choice = { type: 'tool', name: 'respond' };
  }

  const payload = JSON.stringify(body);

  // BEFORE the fetch. A crash mid-request must still leave a trace, and an
  // entry written after a successful response records only the calls that
  // succeeded — which is not the claim the ledger is making.
  const ledgerId = await ledger.record({
    origin,
    destination: 'api.anthropic.com',
    tier: 'cloud',
    task,
    bytes: payload.length,
    payload,
    blockIds
  });

  // A fetch with no ceiling outlives the worker that is waiting on it.
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(new Error('cloud request timed out')), DEFAULT_TIMEOUT_MS);
  const composite = signal
    ? AbortSignal.any([signal, timer.signal])
    : timer.signal;

  let res;
  try {
    res = await fetch(API, { method: 'POST', headers: headers(key), body: payload, signal: composite });
  } catch (err) {
    await ledger.commit(ledgerId, composite.aborted ? 'aborted' : 'failed');
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  if (!res.ok) {
    await ledger.commit(ledgerId, 'failed');
    if (res.status === 401 || res.status === 403) {
      // Tell the user which key went bad instead of failing silently forever.
      await vault.markInvalid();
    }
    // Read retry-after, surface it, stop. A retry loop against a rate limiter
    // is how one slow minute becomes a banned key.
    const retryAfter = Number(res.headers.get('retry-after')) || null;
    throw new CloudError(res.status, `Anthropic API returned ${res.status}`, retryAfter);
  }

  const json = await res.json();
  await ledger.commit(ledgerId, 'sent');

  const output = schema
    ? json.content?.find((c) => c.type === 'tool_use')?.input
    : json.content?.filter((c) => c.type === 'text').map((c) => c.text).join('');

  return { output, usage: json.usage ?? {}, model: json.model ?? model, ledgerId };
}
