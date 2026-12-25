// Adds up what the processes of a test run covered, from the files that they wrote to the directory in NODE_V8_COVERAGE, with Node's own report.
// A process that a test kills while it writes its file leaves half of one. Node then gives up on the whole report, so those files are left out here.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);

/** The line and branch totals per workspace package, and how many files broke off. Uses up the files. */
export function coverageReport(files) {
  let brokenOff = 0;
  for (const name of readdirSync(files)) {
    try {
      JSON.parse(readFileSync(join(files, name), 'utf8'));
    } catch {
      rmSync(join(files, name));
      brokenOff++;
    }
  }
  const directory = mkdtempSync(join(tmpdir(), 'app-mixer-coverage-report-')),
    report = join(directory, 'coverage.lcov');
  try {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        '--test',
        '--experimental-test-coverage',
        // Node 22 counts the test files themselves; Node 24 does not. Excluding them keeps the figure the same on both.
        '--test-coverage-exclude=packages/*/test/**',
        '--test-reporter=lcov',
        `--test-reporter-destination=${report}`,
        '--test-reporter=tap',
        '--test-reporter-destination=stdout',
        self
      ],
      {
        cwd: resolve(dirname(self), '..'),
        encoding: 'utf8',
        maxBuffer: 2 ** 28,
        env: { ...process.env, APP_MIXER_COVERAGE_FILES: files, NODE_TEST_CONTEXT: undefined, NODE_V8_COVERAGE: undefined }
      }
    );
    if (status !== 0) throw Error(`Node could not report the coverage:\n${stdout}${stderr}`);
    return { totals: parseLcov(report), brokenOff };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Sum the LCOV line and branch totals per workspace package. */
function parseLcov(path) {
  const totals = new Map();
  let current, name;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      name = /^packages[/\\]([a-z]+)[/\\]/.exec(line.slice(3))?.[1];
      current = undefined;
      if (name !== undefined) {
        if (!totals.has(name)) totals.set(name, { lines: 0, lineHits: 0, branches: 0, branchHits: 0 });
        current = totals.get(name);
      }
    } else if (current !== undefined) {
      const separator = line.indexOf(':');
      if (separator === -1) continue;
      const key = line.slice(0, separator),
        value = Number(line.slice(separator + 1));
      if (key === 'LF') current.lines += value;
      else if (key === 'LH') current.lineHits += value;
      else if (key === 'BRF') current.branches += value;
      else if (key === 'BRH') current.branchHits += value;
    }
  }
  return totals;
}

// As the only test file of the run above, this moves the files to where that run reads them from.
if (process.argv[1] === self) {
  const files = process.env.APP_MIXER_COVERAGE_FILES;
  for (const name of readdirSync(files)) renameSync(join(files, name), join(process.env.NODE_V8_COVERAGE, name));
}
