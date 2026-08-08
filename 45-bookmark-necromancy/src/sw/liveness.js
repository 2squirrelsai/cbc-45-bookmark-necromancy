/** Same contract as project 36 §4 — extract into @cbc/core liveness/ when this lands.
 *  Differences here: the corpus is thousands, not hundreds, and entirely historical.
 *    · resumable across service-worker restarts, progress persisted
 *    · 2 req/s per origin, batched by origin to amortise connections
 *    · STOPPABLE mid-run — checking 4,000 URLs takes a while and the user must be
 *      able to abandon it and keep the rest of the report
 *    · 'unknown' NEVER means dead */
export const RATE_PER_ORIGIN_PER_SEC = 2;
export async function check(items, { onProgress, signal }) {
  throw new Error('not implemented — TECH-SPEC §5');
}
