/**
 * @typedef {'selection'|'article'|'full'|'intent'} CaptureMode
 * @typedef {{exact:string, prefix:string, suffix:string}} TextQuoteSelector
 * @typedef {{start:number, end:number}} TextPositionSelector
 * @typedef {{quote:TextQuoteSelector, position:TextPositionSelector, path:string}} Anchor
 * @typedef {{id:string, type:'heading'|'para'|'list'|'code'|'table'|'quote',
 *            text:string, markdown:string, anchor:Anchor}} Block
 * @typedef {{url:string, canonicalUrl:string, title:string, siteName:string,
 *            capturedAt:string, mode:CaptureMode, blocks:Block[],
 *            meta:{lang:string, wordCount:number, byline?:string,
 *                  publishedAt?:string, description?:string},
 *            screenshot?:string}} PageCapture
 * @typedef {'low'|'high'} Sensitivity
 * @typedef {{sensitivity:Sensitivity, size:number,
 *            quality:'triage'|'draft'|'final', budget:'free'|'metered'}} TaskProfile
 */
export const CAPTURE_ERRORS = /** @type {const} */ ({
  RESTRICTED_PAGE: 'restricted_page',   // chrome://, Web Store, file:// without the toggle
  NO_CONTENT: 'no_content',
  NO_PERMISSION: 'no_permission'
});
