/**
 * The severity vocabulary shared by the Node reporter and the browser viewer.
 *
 * Kept in `shared/` — and free of Node built-ins — so the report builder can
 * run unchanged inside the single-file HTML viewer.
 */

import { severityRank } from './metrics';
import type { Severity } from '../types';

/** The severity vocabulary, in descending order of risk. */
export const SEVERITY_ORDER: Severity[] = ['blocker', 'critical', 'normal', 'minor', 'trivial'];

/**
 * Ranks a severity so clusters and risk cards can be sorted worst-first.
 *
 * Accepts a plain string because a merged shard or an imported JSON payload
 * can carry a severity this build has never heard of; unknown values sort
 * last rather than crashing the sort.
 */
export function rankSeverity(severity: string): number {
  return severityRank(severity);
}
