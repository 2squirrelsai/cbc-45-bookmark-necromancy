/**
 * TaskProfile -> tier. First match wins:
 *   1. quality:'triage' OR budget:'free'            -> local
 *   2. sensitivity:'high' without per-task consent  -> local, else handoff
 *   3. key + host permission + consent recorded     -> cloud
 *   4. otherwise                                    -> handoff  (the floor)
 */
import { vault } from '../keys/vault.js';
import { gate } from '../consent/gate.js';
import { ledger } from '../consent/ledger.js';
import { localAvailable, runLocal } from './local.js';
import { runCloud } from './cloud.js';
import { openInClaude } from '../deeplink/claude-link.js';

/**
 * @param {import('../capture/types.js').TaskProfile} profile
 * @param {{key:boolean, hostPermission:boolean, consent:boolean,
 *          localAvailable:boolean, perTaskConsent:boolean}} caps
 * @returns {'local'|'cloud'|'handoff'}
 */
export function resolveTier(profile, caps) {
  // Rule 1 checks availability for the same reason rule 2 does: routing to a
  // tier that cannot run is not routing, and handoff is the floor precisely so
  // that every branch terminates in something the user can actually use.
  if (profile.quality === 'triage' || profile.budget === 'free') {
    if (caps.localAvailable) return 'local';
    return caps.key && caps.hostPermission && caps.consent ? 'cloud' : 'handoff';
  }
  if (profile.sensitivity === 'high' && !caps.perTaskConsent)
    return caps.localAvailable ? 'local' : 'handoff';
  if (caps.key && caps.hostPermission && caps.consent) return 'cloud';
  return 'handoff';
}

/** What the current profile can actually reach, asked fresh every time. */
export async function capabilities({ origin, disclosure, perTaskConsent = false } = {}) {
  const [keyState, local, consent, hostPermission] = await Promise.all([
    vault.status(),
    localAvailable(),
    origin ? gate.check(origin, disclosure) : Promise.resolve(false),
    chrome.permissions?.contains
      ? chrome.permissions.contains({ origins: ['https://api.anthropic.com/*'] }).catch(() => false)
      : Promise.resolve(false)
  ]);

  return {
    key: keyState === 'present' || keyState === 'unverified',
    hostPermission,
    consent,
    localAvailable: local,
    perTaskConsent
  };
}

/**
 * @param {{task:string, profile:import('../capture/types.js').TaskProfile,
 *          system:string, input:any, schema?:object, origin?:string,
 *          disclosure?:string, perTaskConsent?:boolean, blockIds?:string[],
 *          signal?:AbortSignal, prompt?:string}} req
 * @returns {Promise<{tier:string, output:any, usage:object, ledgerId:string|null}>}
 */
export async function route(req) {
  const {
    task, profile, system, input, schema, origin, disclosure,
    perTaskConsent = false, blockIds, signal, prompt
  } = req;

  const caps = await capabilities({ origin, disclosure, perTaskConsent });
  const tier = resolveTier(profile, caps);

  if (tier === 'local') {
    // Local inference never leaves the device, so there is nothing to disclose —
    // but the ledger records it anyway. A ledger that only lists the scary
    // entries cannot be used to prove the quiet ones were quiet.
    const ledgerId = await ledger.record({
      origin, destination: 'local', tier: 'local', task, blockIds
    });
    try {
      const output = await runLocal({ task, system, input });
      await ledger.commit(ledgerId, 'sent');
      return { tier, output, usage: {}, ledgerId };
    } catch (err) {
      await ledger.commit(ledgerId, 'failed');
      // The floor tier is the floor for a reason: a missing local model must not
      // become a dead end.
      return handoff({ task, origin, prompt, input, blockIds, cause: err });
    }
  }

  if (tier === 'cloud') {
    const messages = [{
      role: 'user',
      content: typeof input === 'string' ? input : JSON.stringify(input)
    }];
    const res = await runCloud({
      task, system, messages, quality: profile.quality,
      origin, blockIds, schema, signal
    });
    return { tier, output: res.output, usage: res.usage, ledgerId: res.ledgerId };
  }

  return handoff({ task, origin, prompt, input, blockIds });
}

async function handoff({ task, origin, prompt, input, blockIds, cause }) {
  const text = prompt ?? (typeof input === 'string' ? input : JSON.stringify(input, null, 2));
  const ledgerId = await ledger.record({
    origin, destination: 'deeplink', tier: 'handoff', task, bytes: text.length, blockIds
  });
  try {
    const res = await openInClaude({ prompt: text });
    await ledger.commit(ledgerId, 'sent');
    return { tier: 'handoff', output: res, usage: {}, ledgerId, degradedFrom: cause?.message };
  } catch (err) {
    await ledger.commit(ledgerId, 'failed');
    throw err;
  }
}
