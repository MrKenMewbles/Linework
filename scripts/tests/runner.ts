export type TestFn = () => void | Promise<void>;

export interface TestCase {
  suiteId: string;
  suiteLabel: string;
  name: string;
  fn: TestFn;
}

export interface SuiteRegistrar {
  id: string;
  label: string;
  register: (addTest: (name: string, fn: TestFn) => void) => void;
}

export interface CliFilterOptions {
  suites: string[];
  grep: string | null;
  positional: string[];
  listOnly: boolean;
}

export function assert(cond: unknown, message: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export function assertFinite(n: number, label: string): void {
  if (!Number.isFinite(n)) {
    throw new Error(`Expected finite number for ${label}, got ${n}`);
  }
}

export function parseCliArgs(argv: string[]): CliFilterOptions {
  const suites: string[] = [];
  const positional: string[] = [];
  let grep: string | null = null;
  let listOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--list' || arg === '-l') {
      listOnly = true;
      continue;
    }
    if (arg === '--suite' || arg === '-s') {
      const next = argv[++i];
      if (next) {
        suites.push(
          ...next
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean)
        );
      }
      continue;
    }
    if (arg.startsWith('--suite=')) {
      const val = arg.slice('--suite='.length);
      suites.push(
        ...val
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
      continue;
    }
    if (arg === '--grep' || arg === '-g') {
      const next = argv[++i];
      if (next) grep = next;
      continue;
    }
    if (arg.startsWith('--grep=')) {
      grep = arg.slice('--grep='.length) || null;
      continue;
    }
    if (!arg.startsWith('-')) {
      positional.push(arg.trim());
    }
  }

  return { suites, grep, positional, listOnly };
}

export class TestRunner {
  private readonly suites: Array<{ id: string; label: string; cases: TestCase[] }> = [];

  registerSuite(suite: SuiteRegistrar): void {
    const cases: TestCase[] = [];
    suite.register((name, fn) => {
      cases.push({
        suiteId: suite.id,
        suiteLabel: suite.label,
        name,
        fn,
      });
    });
    this.suites.push({ id: suite.id, label: suite.label, cases });
  }

  async run(argv: string[]): Promise<number> {
    const opts = parseCliArgs(argv);
    const knownSuiteIds = new Set(this.suites.map((s) => s.id));
    const totalRegistered = this.suites.reduce((sum, s) => sum + s.cases.length, 0);

    if (opts.listOnly) {
      console.log(`Available Linework test suites (${totalRegistered} tests total):\n`);
      for (const s of this.suites) {
        console.log(`  ${s.id.padEnd(18)} ${String(s.cases.length).padStart(2)} tests  — ${s.label}`);
      }
      console.log('\nUsage examples:');
      console.log('  npm test                         Run all suites');
      console.log('  npm test -- economy              Run a single suite by ID');
      console.log('  npm test -- --suite map,routing  Run multiple suites');
      console.log('  npm test -- --grep transfer      Filter tests by title');
      return 0;
    }

    // Validate explicit --suite IDs
    const unknownSuites = opts.suites.filter((id) => !knownSuiteIds.has(id));
    if (unknownSuites.length > 0) {
      console.error(
        `Unknown test suite(s): ${unknownSuites.join(', ')}.\nAvailable suites: ${Array.from(knownSuiteIds).join(', ')}`
      );
      return 1;
    }

    // Split positional args into exact suite matches vs substring filters
    const suiteFilter = new Set<string>(opts.suites);
    const grepFilter = opts.grep ? opts.grep.toLowerCase() : null;
    const positionalTokens: string[] = [];

    for (const token of opts.positional) {
      const lower = token.toLowerCase();
      if (knownSuiteIds.has(lower)) {
        suiteFilter.add(lower);
      } else {
        positionalTokens.push(lower);
      }
    }

    const selectedSuites = this.suites
      .filter((s) => suiteFilter.size === 0 || suiteFilter.has(s.id))
      .map((s) => ({
        ...s,
        cases: s.cases.filter((tc) => {
          if (grepFilter && !tc.name.toLowerCase().includes(grepFilter)) {
            return false;
          }
          if (positionalTokens.length === 0) return true;
          const haystack = `${tc.suiteId} ${tc.name}`.toLowerCase();
          return positionalTokens.every((tok) => haystack.includes(tok));
        }),
      }))
      .filter((s) => s.cases.length > 0);

    const selectedCount = selectedSuites.reduce((sum, s) => sum + s.cases.length, 0);
    if (selectedCount === 0) {
      console.error('No tests matched the given filter.');
      console.error(`Available suites: ${Array.from(knownSuiteIds).join(', ')}`);
      return 1;
    }

    const skippedCount = totalRegistered - selectedCount;
    const isFiltered = skippedCount > 0;
    console.log(
      isFiltered
        ? `Running Linework automated self-tests (${selectedCount}/${totalRegistered} selected)...`
        : `Running Linework automated self-tests (${totalRegistered} tests across ${this.suites.length} suites)...`
    );

    let passed = 0;
    const failures: Array<{ suiteId: string; name: string; error: string }> = [];
    const totalStart = Date.now();

    for (const suite of selectedSuites) {
      console.log(`\n[${suite.id}] ${suite.label} (${suite.cases.length})`);
      for (const tc of suite.cases) {
        const start = Date.now();
        try {
          await tc.fn();
          const elapsedMs = Date.now() - start;
          passed++;
          const timing = elapsedMs >= 150 ? ` (${(elapsedMs / 1000).toFixed(2)}s)` : '';
          console.log(`  PASS  ${tc.name}${timing}`);
        } catch (err) {
          const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
          failures.push({ suiteId: tc.suiteId, name: tc.name, error: message });
          console.error(`  FAIL  ${tc.name}`);
          console.error(`        ${message}`);
        }
      }
    }

    const totalSec = ((Date.now() - totalStart) / 1000).toFixed(2);
    if (failures.length > 0) {
      console.error('\nFailed tests:');
      for (const f of failures) {
        console.error(`  - [${f.suiteId}] ${f.name}`);
      }
    }

    const skippedSuffix = skippedCount > 0 ? `, ${skippedCount} skipped` : '';
    console.log(
      `\nSelf-test summary: ${passed} passed, ${failures.length} failed${skippedSuffix} (${totalSec}s).`
    );

    return failures.length > 0 ? 1 : 0;
  }
}
