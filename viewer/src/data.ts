/**
 * The wire contract between the Node reporter and this viewer.
 *
 * The types are re-exported from the reporter's own `src/types.ts` rather than
 * mirrored here: `types.ts` is type-only, so it costs the bundle nothing, and a
 * mirror would be a second definition that silently drifts. The payload the
 * viewer reads is the *same object* the reporter built, so a metric can never
 * disagree with the payload it was computed from.
 */

import type { QualityGateThresholdsData, SummaryReport, WireReport } from '../../src/types';
import { expandReport } from '../../src/shared/compact';

export type * from '../../src/types';

/** The gate thresholds, under the name the viewer components use. */
export type QualityGateThresholds = QualityGateThresholdsData;

/**
 * Reads the injected payload, or `undefined` when the page is unpopulated.
 *
 * The boot script has already inflated a compressed payload into the global
 * before this runs, so by the time React mounts the value is a plain object
 * either way. What is left is the shape decision: a compacted payload is
 * expanded back into a full report here, once, so that no component — and no
 * export — ever has to know a transport format existed.
 */
export function readReport(): SummaryReport | undefined {
  const raw = (window as unknown as { __PLAYWRIGHT_SUMMARY_DATA__?: SummaryReport | WireReport })
    .__PLAYWRIGHT_SUMMARY_DATA__;

  if (!raw || typeof raw !== 'object' || raw.version !== 3) {
    return undefined;
  }

  return expandReport(raw);
}
