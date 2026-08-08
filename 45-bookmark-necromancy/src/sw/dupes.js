/** Three deterministic tiers. TECH-SPEC §4.
 *  REPORT THE SPAN: "saved four times between 2017 and 2021" is far more
 *  interesting than "4 duplicates", and it costs nothing to compute. */
export const TIERS = ['exact', 'near', 'probable'];
export const TITLE_SIMILARITY = 0.9;
export function findDuplicates(items) { throw new Error('not implemented — TECH-SPEC §4'); }
