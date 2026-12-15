/**
 * Re-exports the reporter's own report builder into the viewer bundle.
 *
 * The Import Playwright JSON flow rebuilds a full `SummaryReport` in the
 * browser. Running the *reporter's* builder — rather than a second
 * implementation written for the browser — is what guarantees an imported run
 * shows the same numbers as a run the reporter produced.
 */

export {
  buildClusters,
  buildDiff,
  buildEpics,
  buildOwners,
  buildProjectStats,
  buildQuarantine,
  buildReport,
  buildSeverities,
  buildTimeline,
  enrichTests,
  type BuildReportInput,
} from '../../src/report';
