/**
 * Re-exports the Node reporter's shared modules into the viewer bundle.
 *
 * There is deliberately no second implementation: every number the UI renders
 * is produced by the exact same code the reporter used, so the HTML, the
 * Markdown, the PR comment, the Slack payload and the Executive Brief cannot
 * disagree.
 */
export * from '../../src/shared/metrics';
export {
  formatPixelMismatch,
  parsePixelMismatch,
  samePixelMismatch,
  type PixelMismatch,
} from '../../src/shared/pixel-diff';
export { serializeForScript } from '../../src/shared/payload';
export { compactReport, expandReport } from '../../src/shared/compact';
export { toPosix, quoteShellArg, testTarget, rerunCommandFor } from '../../src/shared/paths';
export { normalizeSeverity, resolveTaxonomy } from '../../src/shared/taxonomy';
export { redactCurl, redactDeep, redactSecrets, redactUrl } from '../../src/shared/redact';
export {
  buildTestHistorySignal,
  findQuarantineCandidates,
} from '../../src/shared/history-signals';
export {
  classifyFailure,
  compileFailureCategories,
  failureCategoryName,
  type CustomFailureCategory,
} from '../../src/utils';
