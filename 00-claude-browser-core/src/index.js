/**
 * @cbc/core — the only public import path. Deep imports are rejected by verify.mjs.
 * @see ../docs/TECH-SPEC.md
 */
export { capturePage, captureSelection, CaptureError, isCaptureError } from './capture/extract.js';
export { createAnchor, resolveAnchor, resolveQuote, quoteFrom } from './capture/anchor.js';
export { toMarkdown }                    from './capture/markdown.js';
export { route, resolveTier, capabilities } from './route/router.js';
export { runLocal, localAvailable, localCapabilities } from './route/local.js';
export { validateKey, CloudError }       from './route/cloud.js';
export { ledger, installSweep }          from './consent/ledger.js';
export { gate, POLICY_VERSION }          from './consent/gate.js';
export { vault }                         from './keys/vault.js';
export { openInClaude, probeDeepLink, schemeAvailability, setSchemeAvailability } from './deeplink/claude-link.js';
export { ensureOffscreen, closeOffscreen } from './offscreen/host.js';
export { mountPanel, openPanel, enablePanel, setPanelBehavior } from './panel/shell.js';
export { config, db }                    from './store/config.js';
export { envelope, createListener }      from './msg.js';
export { clusterTabs, colorFor, GROUP_COLORS } from './cluster/index.js';
