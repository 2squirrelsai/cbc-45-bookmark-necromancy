/**
 * First-transfer-per-origin affirmative consent (Purple Nickel compliance).
 * Stores the grant WITH a policy version string; a version change re-prompts —
 * that is the Aug 1 2026 "proactively notify on data-handling change" rule.
 *
 * This module records decisions; it does not make them and it does not render
 * anything. The app shows the disclosure panel and calls grant() only after the
 * user has affirmatively agreed. A grant written without a user having seen the
 * text is the thing the Chrome Web Store policy exists to stop, and nothing here
 * can tell the difference — so the call site carries that responsibility, and
 * the disclosure text is hashed into the record to make what they saw auditable.
 */
export const POLICY_VERSION = '2026-08-01';

export const CONSENT_KEY = 'cbc:consent';

const readAll = async () => (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY] ?? {};

/** Normalize to a scheme+host origin so a grant covers a site, not a URL. */
export function toOrigin(input) {
  if (!input) throw new TypeError('an origin is required');
  try { return new URL(input).origin; } catch { return String(input); }
}

async function digest(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text ?? '')));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const gate = {
  /**
   * Has this origin been granted, under the current policy and the disclosure
   * the user is about to be shown?
   *
   * Passing `disclosure` is what makes a changed disclosure re-prompt. Omit it
   * and only the policy version is checked, which is the weaker guarantee.
   *
   * @param {string} origin
   * @param {string} [disclosure] the exact text the user will see
   * @returns {Promise<boolean>}
   */
  async check(origin, disclosure) {
    const rec = (await readAll())[toOrigin(origin)];
    if (!rec) return false;
    if (rec.policyVersion !== POLICY_VERSION) return false;
    if (disclosure !== undefined && rec.disclosureHash !== await digest(disclosure)) return false;
    return true;
  },

  /**
   * Why the gate is closed, for a UI that wants to say something more useful
   * than "please confirm" the second time around.
   * @returns {Promise<{granted:boolean, reason:'granted'|'never'|'policy-changed'|'disclosure-changed', at?:string}>}
   */
  async inspect(origin, disclosure) {
    const rec = (await readAll())[toOrigin(origin)];
    if (!rec) return { granted: false, reason: 'never' };
    if (rec.policyVersion !== POLICY_VERSION) {
      return { granted: false, reason: 'policy-changed', at: rec.at };
    }
    if (disclosure !== undefined && rec.disclosureHash !== await digest(disclosure)) {
      return { granted: false, reason: 'disclosure-changed', at: rec.at };
    }
    return { granted: true, reason: 'granted', at: rec.at };
  },

  /**
   * Record an affirmative grant. Call ONLY after the user has agreed to the
   * exact `disclosure` text passed here.
   *
   * @param {string} origin
   * @param {string} disclosure
   * @returns {Promise<void>}
   */
  async grant(origin, disclosure) {
    if (typeof disclosure !== 'string' || !disclosure.trim()) {
      throw new TypeError('a grant must record the disclosure text the user agreed to');
    }
    const key = toOrigin(origin);
    const all = await readAll();
    all[key] = {
      at: new Date().toISOString(),
      policyVersion: POLICY_VERSION,
      disclosureHash: await digest(disclosure)
    };
    await chrome.storage.local.set({ [CONSENT_KEY]: all });
  },

  /** @deprecated Use grant(). Kept because the skeleton's surface named it this. */
  async request(origin, disclosure) {
    return gate.grant(origin, disclosure);
  },

  async revoke(origin) {
    const all = await readAll();
    delete all[toOrigin(origin)];
    await chrome.storage.local.set({ [CONSENT_KEY]: all });
  },

  /** Every origin currently granted — what a "sites you've allowed" screen renders. */
  async list() {
    const all = await readAll();
    return Object.entries(all).map(([origin, rec]) => ({ origin, ...rec }));
  },

  async revokeAll() {
    await chrome.storage.local.set({ [CONSENT_KEY]: {} });
  }
};
