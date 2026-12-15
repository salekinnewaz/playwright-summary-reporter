/**
 * Playwright-shaped fixtures for the reporter's integration tests.
 *
 * These build a *real* suite tree — root → project → file → describe → test —
 * rather than stubbing `titlePath()` and `parent`, because the collector walks
 * that tree to resolve the project, the title segments and the fallback epic.
 * A stubbed `titlePath()` would let a regression in that walk pass silently.
 *
 * Nothing here is imported by `src/` or `viewer/`; it exists only so a test can
 * drive the reporter's public lifecycle without launching a browser.
 */

import type {
  FullConfig,
  FullResult,
  Suite,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';

/** A suite node, mirroring the fields the collector reads. */
class SuiteNode {
  title: string;
  type: 'root' | 'project' | 'file' | 'describe';
  parent: SuiteNode | undefined;
  readonly suites: SuiteNode[] = [];
  readonly tests: TestCaseNode[] = [];
  private projectUse: { browserName?: string } | undefined;

  constructor(title: string, type: SuiteNode['type'], parent?: SuiteNode) {
    this.title = title;
    this.type = type;
    this.parent = parent;

    if (parent) {
      parent.suites.push(this);
    }
  }

  /** Declares the `use` block a project suite carries. */
  withUse(use: { browserName?: string }): this {
    this.projectUse = use;

    return this;
  }

  project(): { use?: { browserName?: string } } | undefined {
    return this.projectUse ? { use: this.projectUse } : undefined;
  }

  titlePath(): string[] {
    const segments: string[] = [this.title];
    let node: SuiteNode | undefined = this.parent;

    while (node) {
      segments.unshift(node.title);
      node = node.parent;
    }

    return segments;
  }

  allTests(): TestCaseNode[] {
    return [...this.tests, ...this.suites.flatMap((child) => child.allTests())];
  }

  asSuite(): Suite {
    return this as unknown as Suite;
  }
}

/** A test case node. */
class TestCaseNode {
  readonly id: string;
  title: string;
  location: { file: string; line: number };
  tags: string[];
  annotations: { type: string; description?: string }[];
  outcomeValue: string;
  parent!: SuiteNode;

  constructor(
    id: string,
    title: string,
    location: { file: string; line: number },
    outcomeValue = 'expected',
  ) {
    this.id = id;
    this.title = title;
    this.location = location;
    this.tags = [];
    this.annotations = [];
    this.outcomeValue = outcomeValue;
  }

  outcome(): string {
    return this.outcomeValue;
  }

  titlePath(): string[] {
    return [...this.parent.titlePath(), this.title];
  }

  asTestCase(): TestCase {
    return this as unknown as TestCase;
  }
}

/** Everything a fixture run needs to describe one test. */
export interface TestSpec {
  /** Stable id; defaults to `${project}::${title}`. */
  id?: string;
  title: string;
  project: string;
  file: string;
  line: number;
  /** Describe blocks between the file and the test, outermost first. */
  describes?: string[];
  tags?: string[];
  annotations?: { type: string; description?: string }[];
  /** What `test.outcome()` returns. */
  outcome?: 'expected' | 'unexpected' | 'flaky' | 'skipped';
  /** One entry per retry attempt, in order. */
  attempts: AttemptSpec[];
}

/** One retry attempt of a test. */
export interface AttemptSpec {
  status: 'passed' | 'failed' | 'timedOut' | 'interrupted' | 'skipped';
  duration: number;
  retry?: number;
  startTime?: number;
  workerIndex?: number;
  error?: { message?: string; stack?: string; location?: { file: string; line: number } };
  steps?: StepSpec[];
  attachments?: AttachmentSpec[];
  stdout?: (string | Buffer)[];
  stderr?: (string | Buffer)[];
}

/** A `test.step()` node. */
export interface StepSpec {
  title: string;
  category?: string;
  duration?: number;
  error?: { message?: string };
  steps?: StepSpec[];
}

/** One attachment on a result. */
export interface AttachmentSpec {
  name: string;
  contentType: string;
  /** Present for an in-memory attachment. */
  body?: Buffer;
  /** Present for an on-disk attachment. */
  path?: string;
}

/** A whole fixture run: a tree of tests plus the config that produced it. */
export interface RunFixture {
  config: FullConfig;
  suite: Suite;
  /** Every test, so the driver can emit `onTestEnd` in a chosen order. */
  tests: { spec: TestSpec; node: TestCaseNode }[];
}

/** Options for {@link buildRun}. */
export interface BuildRunOptions {
  workers?: number;
  shard?: { current: number; total: number };
  playwrightVersion?: string;
  baseUrl?: string;
  projects?: string[];
}

/**
 * Builds a real suite tree from a flat list of test specs.
 *
 * `suite.suites` is what `collectConfig` reads to discover the project names,
 * and `suite.allTests()` is what `onBegin` records as the planned set — so the
 * never-ran accounting is exercised by omitting a spec from the emitted
 * results rather than by stubbing an internal.
 */
export function buildRun(specs: TestSpec[], options: BuildRunOptions = {}): RunFixture {
  const root = new SuiteNode('', 'root');
  const projectNames = options.projects ?? [...new Set(specs.map((spec) => spec.project))];
  const byProject = new Map<string, SuiteNode>();

  for (const name of projectNames) {
    byProject.set(name, new SuiteNode(name, 'project', root).withUse({ browserName: name }));
  }

  const tests: RunFixture['tests'] = [];

  for (const spec of specs) {
    let parent = byProject.get(spec.project);

    if (!parent) {
      parent = new SuiteNode(spec.project, 'project', root).withUse({ browserName: spec.project });
      byProject.set(spec.project, parent);
    }

    let fileSuite = parent.suites.find((child) => child.type === 'file' && child.title === spec.file);

    if (!fileSuite) {
      fileSuite = new SuiteNode(spec.file, 'file', parent);
    }

    let cursor = fileSuite;

    for (const describe of spec.describes ?? []) {
      const existing = cursor.suites.find((child) => child.type === 'describe' && child.title === describe);

      cursor = existing ?? new SuiteNode(describe, 'describe', cursor);
    }

    const node = new TestCaseNode(
      spec.id ?? `${spec.project}::${spec.title}`,
      spec.title,
      { file: spec.file, line: spec.line },
      spec.outcome ?? 'expected',
    );

    node.tags = spec.tags ?? [];
    node.annotations = spec.annotations ?? [];
    node.parent = cursor;
    cursor.tests.push(node);
    tests.push({ spec, node });
  }

  const config = {
    workers: options.workers ?? 1,
    version: options.playwrightVersion ?? '1.40.0',
    shard: options.shard,
    projects: projectNames.map((name) => ({ name, use: {} })),
  } as unknown as FullConfig;

  return { config, suite: root.asSuite(), tests };
}

/** Converts a step spec into the shape Playwright hands the reporter. */
function toStep(step: StepSpec, offset = 0): Record<string, unknown> {
  return {
    title: step.title,
    category: step.category ?? 'test.step',
    duration: step.duration ?? 0,
    startTime: offset,
    ...(step.error ? { error: step.error } : {}),
    steps: (step.steps ?? []).map((child, index) => toStep(child, offset + index)),
  };
}

/** Converts an attempt spec into a `TestResult`. */
export function toResult(spec: AttemptSpec, retry = 0): TestResult {
  return {
    status: spec.status,
    duration: spec.duration,
    retry: spec.retry ?? retry,
    startTime: spec.startTime ?? new Date(1_700_000_000_000),
    workerIndex: spec.workerIndex ?? 0,
    steps: (spec.steps ?? []).map((step) => toStep(step)),
    attachments: (spec.attachments ?? []).map((attachment) => ({
      name: attachment.name,
      contentType: attachment.contentType,
      ...(attachment.path ? { path: attachment.path } : {}),
      ...(attachment.body ? { body: attachment.body } : {}),
    })),
    stdout: spec.stdout ?? [],
    stderr: spec.stderr ?? [],
    ...(spec.error ? { error: spec.error } : {}),
  } as unknown as TestResult;
}

/** A `FullResult` with the given terminal status. */
export function toFullResult(status: 'passed' | 'failed' | 'timedout' | 'interrupted'): FullResult {
  return { status } as unknown as FullResult;
}

/** How a fixture run is driven through the reporter lifecycle. */
export interface DriveOptions {
  /** Terminal status Playwright reports from `onEnd`. */
  endStatus?: 'passed' | 'failed' | 'timedout' | 'interrupted';
  /**
   * Selects which planned tests actually produce a result, which is how an
   * interrupted run is simulated: the suite is announced in `onBegin`, then
   * some of its tests never reach `onTestEnd`.
   */
  emit?: (spec: TestSpec) => boolean;
  /** Errors raised outside any test, delivered before `onEnd`. */
  errors?: { message?: string; stack?: string }[];
}

/**
 * Drives one reporter through the whole lifecycle.
 *
 * Ordering is the real Playwright ordering — `onBegin`, then every attempt of
 * every emitted test, then any run-level errors, then `onEnd` — so a reporter
 * that depends on state being set up earlier fails here exactly as it would in
 * a real run.
 */
export function drive(
  reporter: {
    onBegin(config: FullConfig, suite: Suite): void;
    onTestEnd(test: TestCase, result: TestResult): void;
    onError(error: { message?: string; stack?: string }): void;
    onEnd(result: FullResult): Promise<void>;
  },
  fixture: RunFixture,
  options: DriveOptions = {},
): Promise<void> {
  const { endStatus = 'passed', emit = () => true, errors = [] } = options;

  reporter.onBegin(fixture.config, fixture.suite);

  for (const { spec, node } of fixture.tests) {
    if (!emit(spec)) {
      continue;
    }

    spec.attempts.forEach((attempt, index) => {
      reporter.onTestEnd(node.asTestCase(), toResult(attempt, index));
    });
  }

  for (const error of errors) {
    reporter.onError(error);
  }

  return reporter.onEnd(toFullResult(endStatus));
}
