/** Era detection — deterministic, and the most enjoyable part of the product.
 *  TECH-SPEC §3.
 *
 *  Bucket dateAdded by week, run change-point detection, and require a minimum of
 *  8 bookmarks across 3 weeks. Then add the line that makes it land: WHEN THE TOPIC
 *  LAST APPEARED in the corpus.
 *
 *    "You had a six-month obsession with Kubernetes networking in 2019. 84
 *     bookmarks. You have not saved anything about it since March 2020."
 *
 *  That is arithmetic over timestamps and it reads as insight.
 *
 *  TONE RULE: eras are described FACTUALLY. No "you never finished", no
 *  "abandoned", no commentary on follow-through. The user supplies their own
 *  feelings about their bookmark folder; we supply the dates. */
export const MIN_ERA_BOOKMARKS = 8;
export const MIN_ERA_WEEKS = 3;
export function detectEras(items) { throw new Error('not implemented — TECH-SPEC §3'); }
