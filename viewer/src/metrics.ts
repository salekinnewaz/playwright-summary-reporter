/**
 * Re-exports the Node reporter's shared modules into the viewer bundle.
 *
 * There is deliberately no second implementation: every number the UI renders
 * is produced by the exact same code the reporter used, so the HTML, the
 * Markdown, the PR comment, the Slack payload and the Executive Brief cannot
 * disagree.
 */
export * from '../../src/shared/metrics';
export { serializeForScript } from '../../src/shared/payload';
export { toPosix, quoteShellArg, testTarget } from '../../src/shared/paths';
export { normalizeSeverity, resolveTaxonomy } from '../../src/shared/taxonomy';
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
