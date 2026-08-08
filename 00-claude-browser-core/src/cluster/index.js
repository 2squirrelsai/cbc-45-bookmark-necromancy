/** Tab clustering — shared by 06-tab-harvest and 08-tab-choreographer.
 *
 *  Two tiers, local only, nothing is ever transmitted:
 *    Tier 1: Chrome built-in AI (LanguageModel) — feature-detected at CALL time.
 *    Tier 2: Lexical / host-token similarity — deterministic fallback.
 *
 *  Signal resolution order per tab:
 *    1. tab.title        → tokenise title words
 *    2. tab.favIconUrl   → parse host, use host parts as tokens
 *    3. neither          → place in `unidentified` bucket (never silently dropped)
 *
 *  Rules:
 *    - A cluster of one tab is valid; the caller decides what to do with singletons.
 *    - The `origins` array on each cluster contains unique http(s) origins only.
 *    - Never awaits LanguageModel at module-load time (see route/local.js pattern).
 */

export const CLUSTER_BUDGET_MS = 2000;

// Stop-words stripped during tokenisation — defined at module scope to avoid
// re-allocating the Set on every call.
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'is', 'for', 'www']);

/** @type {string[]} */
export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

/**
 * Deterministic color assignment — same label always yields the same color.
 * @param {string} label
 * @returns {string}
 */
export function colorFor(label) {
  let h = 0;
  for (const c of label) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length];
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * Extract the clustering signal string for a tab.
 * Returns null when neither title nor favIconUrl is usable.
 * @param {{ title?: string|null, favIconUrl?: string|null }} tab
 * @returns {string|null}
 */
function signalFor(tab) {
  if (tab.title && tab.title.trim()) return tab.title.trim();
  if (tab.favIconUrl && tab.favIconUrl.trim()) {
    try {
      return new URL(tab.favIconUrl).host;
    } catch {
      // malformed favIconUrl — fall through
    }
  }
  return null;
}

/**
 * Tokenise a signal string into lower-cased words, stripping short stop-words.
 * @param {string} signal
 * @returns {string[]}
 */
function tokenise(signal) {
  return signal
    .toLowerCase()
    .split(/[\s\-_./:?&#|]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/**
 * Extract unique http(s) origins from a set of tabs.
 * @param {Array<{url?: string|null, favIconUrl?: string|null}>} tabs
 * @returns {string[]}
 */
function originsFor(tabs) {
  const seen = new Set();
  for (const tab of tabs) {
    const raw = tab.url || tab.favIconUrl || '';
    try {
      const { origin, protocol } = new URL(raw);
      if ((protocol === 'http:' || protocol === 'https:') && !seen.has(origin)) {
        seen.add(origin);
      }
    } catch {
      // skip unparseable URLs
    }
  }
  return [...seen];
}

// ── Tier 1: Chrome built-in AI ────────────────────────────────────────────────

/**
 * Attempt clustering via Chrome's LanguageModel API.
 * Feature-detects at call time; returns null on any failure so caller falls back.
 *
 * @param {Array<{id: number, title?: string|null, favIconUrl?: string|null, url?: string|null}>} tabs
 * @param {string[]} signals  — pre-computed signal string for each tab (parallel array)
 * @returns {Promise<Array<{label: string, ids: number[], confidence: number}>|null>}
 */
async function clusterWithAI(tabs, signals) {
  const api = globalThis.LanguageModel;
  if (!api?.availability) return null;
  try {
    const avail = await api.availability();
    if (avail !== 'available') return null;
  } catch {
    return null;
  }

  // Build a compact numbered list: "1: <signal>\n2: ..."
  const list = signals.map((s, i) => `${i + 1}: ${s}`).join('\n');

  const system =
    'You group browser tabs. Reply with ONLY a JSON array: [{label,ids,confidence}]. ' +
    'ids are 1-based integers from the input. confidence is 0–1. No explanation.';

  const prompt = `Group these tabs by topic:\n${list}`;

  try {
    const session = await api.create({
      initialPrompts: [{ role: 'system', content: system }],
    });
    let raw;
    try {
      raw = await session.prompt(prompt);
    } finally {
      session.destroy?.();
    }

    // Pull out the first JSON array from the response (model sometimes adds prose).
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return null;

    // Validate shape and 1-based index bounds.
    const n = tabs.length;
    for (const item of parsed) {
      if (
        typeof item.label !== 'string' ||
        !Array.isArray(item.ids) ||
        item.ids.some((id) => !Number.isInteger(id) || id < 1 || id > n)
      ) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

// ── Tier 2: Lexical / host-token similarity ───────────────────────────────────

/**
 * Pure lexical grouping. Deterministic across runs.
 *
 * Strategy:
 *   - Tabs whose signal shares the same dominant host token are grouped together.
 *   - Remaining tabs are linked to any group with which they share ≥2 title tokens.
 *   - Anything unlinked forms its own singleton cluster.
 *
 * @param {number[]} indices  — indices into `tabs` / `signals` arrays to cluster
 * @param {string[]} signals  — signal string for each tab (parallel to `tabs`)
 * @returns {Array<{label: string, memberIndices: number[]}>}
 */
function clusterLexical(indices, signals) {
  /** @type {Map<string, number[]>} host → [tabIndex, ...] */
  const byHost = new Map();
  /** @type {Map<number, string[]>} tabIndex → tokens */
  const tokenMap = new Map();

  for (const i of indices) {
    const tokens = tokenise(signals[i]);
    tokenMap.set(i, tokens);
    // Use the first token as a proxy for "dominant host / topic token".
    const hostToken = tokens[0] ?? '__none__';
    if (!byHost.has(hostToken)) byHost.set(hostToken, []);
    byHost.get(hostToken).push(i);
  }

  // Seed clusters from host-token groups.
  /** @type {Array<Set<number>>} */
  const clusters = [];

  for (const [, members] of byHost) {
    clusters.push(new Set(members));
  }

  // Second pass: link any tab that shares ≥2 tokens with an existing cluster member.
  // (All tabs are already in some cluster from the first pass, so this merges clusters.)
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        // Check if any member of cluster b shares ≥2 tokens with any member of cluster a.
        for (const ia of clusters[a]) {
          const ta = tokenMap.get(ia) ?? [];
          for (const ib of clusters[b]) {
            const tbSet = new Set(tokenMap.get(ib) ?? []);
            const shared = ta.filter((t) => tbSet.has(t));
            if (shared.length >= 2) {
              // Merge b into a.
              for (const m of clusters[b]) clusters[a].add(m);
              clusters.splice(b, 1);
              merged = true;
              break outer;
            }
          }
        }
      }
    }
  }

  // Convert sets to labeled results.
  return clusters.map((memberSet) => {
    const members = [...memberSet].sort((a, b) => a - b); // deterministic order
    // Label = most common token across all members in this cluster.
    const freq = new Map();
    for (const i of members) {
      for (const t of tokenMap.get(i) ?? []) {
        freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    let label = 'other';
    let best = 0;
    // Sort by frequency then alphabetically for determinism.
    for (const [t, count] of [...freq].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (count > best) { best = count; label = t; }
    }
    return { label, memberIndices: members };
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * @typedef {{ id: number, index?: number, groupId?: number, pinned?: boolean,
 *             favIconUrl?: string|null, title?: string|null, url?: string|null }} Tab
 */

/**
 * @typedef {{ id: string, label: string, confidence: number,
 *             tabIds: number[], origins: string[] }} ClusterResult
 * @property {number} confidence  0–1 quality signal: AI supplies it directly
 *   (defaulting to 0.8 when omitted); lexical fallback always uses 0.5.
 */

/**
 * Cluster an array of tab objects into semantic groups.
 *
 * Tries Chrome's built-in LanguageModel first (Tier 1, on-device, private).
 * Falls back to lexical/host-token grouping (Tier 2) if the model is unavailable
 * or fails. Tabs with no usable signal are placed in `unidentified`; when AI is
 * used, `unidentified` may also contain tabs the model failed to assign to any group.
 *
 * @param {Tab[]} tabs
 * @returns {Promise<{ clusters: ClusterResult[], unidentified: Tab[] }>}
 */
export async function clusterTabs(tabs) {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return { clusters: [], unidentified: [] };
  }

  /** @type {Tab[]} */
  const unidentified = [];
  /** @type {number[]} clusterable indices into `tabs` */
  const clusterable = [];
  /** @type {string[]} signal for each tab in `tabs` (null for unidentified) */
  const signals = new Array(tabs.length).fill(null);

  for (let i = 0; i < tabs.length; i++) {
    const sig = signalFor(tabs[i]);
    if (sig === null) {
      unidentified.push(tabs[i]);
    } else {
      signals[i] = sig;
      clusterable.push(i);
    }
  }

  if (clusterable.length === 0) {
    return { clusters: [], unidentified };
  }

  // ── Tier 1: attempt AI clustering ─────────────────────────────────────────
  const clusterableSignals = clusterable.map((i) => signals[i]);
  const clusterableTabs = clusterable.map((i) => tabs[i]);

  let rawGroups = await Promise.race([
    clusterWithAI(clusterableTabs, clusterableSignals),
    new Promise(resolve => {
      AbortSignal.timeout(CLUSTER_BUDGET_MS).addEventListener('abort', () => resolve(null));
    }),
  ]);

  if (rawGroups) {
    // AI returned valid groups. Map 1-based ids back to real tab indices.
    /** @type {ClusterResult[]} */
    const clusters = rawGroups.map((g, gi) => {
      // g.ids are 1-based indices into clusterableTabs.
      const memberTabs = g.ids.map((oneBase) => clusterableTabs[oneBase - 1]).filter(Boolean);
      return {
        id: `ai-${gi}`,
        label: String(g.label),
        confidence: typeof g.confidence === 'number' ? g.confidence : 0.8,
        tabIds: memberTabs.map((t) => t.id),
        origins: originsFor(memberTabs),
      };
    }).filter((c) => c.tabIds.length > 0);

    // Any tab not covered by AI groups falls into unidentified.
    const coveredIds = new Set(clusters.flatMap((c) => c.tabIds));
    for (const t of clusterableTabs) {
      if (!coveredIds.has(t.id)) unidentified.push(t);
    }

    return { clusters, unidentified };
  }

  // ── Tier 2: lexical fallback ───────────────────────────────────────────────
  const lexGroups = clusterLexical(clusterable, signals);

  /** @type {ClusterResult[]} */
  const clusters = lexGroups.map((g, gi) => {
    const memberTabs = g.memberIndices.map((i) => tabs[i]);
    return {
      id: `lex-${gi}`,
      label: g.label,
      confidence: 0.5,
      tabIds: memberTabs.map((t) => t.id),
      origins: originsFor(memberTabs),
    };
  }).filter((c) => c.tabIds.length > 0);

  return { clusters, unidentified };
}
