/**
 * Native taxonomy resolution shared by the Node reporter and the browser
 * viewer.
 *
 * Pure string work with no Node built-ins, so the viewer's Import Playwright
 * JSON flow resolves tags and annotations exactly the way the reporter does.
 */

import type { Severity, TestTaxonomy } from '../types';

/** Coerces a severity tag/annotation value onto the supported vocabulary. */
export function normalizeSeverity(value: string | undefined): Severity | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.toLowerCase().trim().replace(/^@?severity[:/-]?/, '');

  if (
    normalized === 'blocker' ||
    normalized === 'critical' ||
    normalized === 'normal' ||
    normalized === 'minor' ||
    normalized === 'trivial'
  ) {
    return normalized;
  }

  return undefined;
}

/**
 * Resolves the native taxonomy for a test.
 *
 * Tags and annotations are both accepted because teams split on which one they
 * use; annotations win when both are present because they are explicit.
 * Everything falls back rather than throwing — a missing epic is `General`,
 * not a crash.
 */
export function resolveTaxonomy(
  tags: string[],
  annotations: { type: string; description?: string }[],
  fallbackEpic: string,
  fallbackFeature: string,
): TestTaxonomy {
  const findTag = (prefix: string): string | undefined => {
    const match = tags.find((tag) => tag.toLowerCase().startsWith(`@${prefix}:`));

    return match ? match.slice(prefix.length + 2) : undefined;
  };

  const findAnnotation = (type: string): string | undefined =>
    annotations.find((annotation) => annotation.type.toLowerCase() === type)?.description;

  const epic = findAnnotation('epic') ?? findTag('epic') ?? fallbackEpic;
  const feature = findAnnotation('feature') ?? findTag('feature') ?? fallbackFeature;
  const story = findAnnotation('story') ?? findTag('story') ?? feature;
  const severity =
    normalizeSeverity(findAnnotation('severity')) ?? normalizeSeverity(findTag('severity')) ?? 'normal';
  const owner = findAnnotation('owner') ?? findTag('owner') ?? 'unassigned';
  const issue = findAnnotation('issue') ?? findTag('issue');
  const knownIssue = findAnnotation('known-issue');

  return {
    epic,
    feature,
    story,
    severity,
    owner,
    ...(issue ? { issue } : {}),
    ...(knownIssue ? { knownIssue } : {}),
  };
}
