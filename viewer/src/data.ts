/**
 * The wire contract between the Node reporter and this viewer.
 *
 * The types are re-exported from the reporter's own `src/types.ts` rather than
 * mirrored here: `types.ts` is type-only, so it costs the bundle nothing, and a
 * mirror would be a second definition that silently drifts. The payload the
 * viewer reads is the *same object* the reporter built, so a metric can never
 * disagree with the payload it was computed from.
 */

import type { QualityGateThresholdsData } from '../../src/types';

export type * from '../../src/types';

/** The gate thresholds, under the name the viewer components use. */
export type QualityGateThresholds = QualityGateThresholdsData;

/** Reads the injected payload, or `undefined` when the page is unpopulated. */
export function readReport(): import('../../src/types').SummaryReport | undefined {
  const raw = (
    window as unknown as { __PLAYWRIGHT_SUMMARY_DATA__?: import('../../src/types').SummaryReport }
  ).__PLAYWRIGHT_SUMMARY_DATA__;

  return raw && typeof raw === 'object' && raw.version === 3 ? raw : undefined;
}
