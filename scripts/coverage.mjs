// FEAT-017: run the default test suite under Node's built-in coverage, report a line and branch figure per workspace package,
// and exit non-zero when any package falls below its threshold. The thresholds sit just under the measured baseline so a
// regression in any package fails the run instead of silently eroding coverage. The opt-in tests (PostgreSQL, browser, Docker)
// stay skipped, so the figures describe the default suite that every change runs.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageReport } from './coverage-report.mjs';
import './test-file-limit.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Minimum line and branch coverage, in percent, per package. */
const thresholds = {
  core: { lines: 88, branches: 88 },
  cli: { lines: 97, branches: 78 },
  web: { lines: 94, branches: 85 },
  native: { lines: 73, branches: 90 },
  agent: { lines: 64, branches: 85 },
  shared: { lines: 98, branches: 93 }
};
const testPackages = Object.keys(thresholds);
const configured = process.env.APP_MIXER_TEST_CONCURRENCY;
if (configured !== undefined && (!/^[1-9]\d?$/.test(configured) || Number(configured) > 32)) {
  console.error('APP_MIXER_TEST_CONCURRENCY must be an integer from 1 to 32');
  process.exit(1);
}
const concurrency = configured ?? (process.platform === 'win32' ? Math.min(8, availableParallelism()) : '8');
const files = testPackages.flatMap(name => {
  const folder = join(root, 'packages', name, 'test');
  return readdirSync(folder)
    .filter(entry => entry.endsWith('.test.mjs'))
    .map(entry => join('packages', name, 'test', entry))
    .sort();
});
const directory = mkdtempSync(join(tmpdir(), 'app-mixer-coverage-'));
const flags = ['--import', new URL('./test-file-limit.mjs', import.meta.url).href, '--test', `--test-concurrency=${concurrency}`, '--test-reporter=dot'];
const child = spawn(process.execPath, [...flags, ...files], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, NODE_V8_COVERAGE: directory } });
child.once('error', error => {
  console.error(error.message);
  rmSync(directory, { recursive: true, force: true });
  process.exit(1);
});
child.once('exit', (code, signal) => {
  if (code !== 0) {
    console.error(`Coverage needs the test suite to pass first (exit ${code ?? signal}).`);
    rmSync(directory, { recursive: true, force: true });
    process.exit(1);
  }
  const { totals: measured, brokenOff } = coverageReport(directory);
  rmSync(directory, { recursive: true, force: true });
  if (brokenOff > 0) console.log(`\nLeft out ${brokenOff} coverage file${brokenOff === 1 ? '' : 's'} of processes that were killed while they wrote ${brokenOff === 1 ? 'it' : 'them'}.`);
  const rows = testPackages.map(name => {
    const totals = measured.get(name);
    if (!totals || totals.lines === 0) return { name, lines: null, branches: null, threshold: thresholds[name], covered: false };
    const lines = (100 * totals.lineHits) / totals.lines;
    const branches = totals.branches === 0 ? null : (100 * totals.branchHits) / totals.branches;
    return { name, lines, branches, threshold: thresholds[name], covered: lines >= thresholds[name].lines && (branches === null || branches >= thresholds[name].branches) };
  });
  console.log('\nCoverage (line %, branch %) per package, thresholds in parentheses:');
  for (const row of rows) {
    const figure = value => (value === null ? '  n/a' : value.toFixed(2).padStart(6));
    const branchThreshold = row.threshold.branches === null ? ' n/a' : String(row.threshold.branches).padStart(4);
    const lineThreshold = String(row.threshold.lines).padStart(4);
    const state = row.covered ? 'ok' : 'BELOW THRESHOLD';
    console.log(`  ${row.name.padEnd(8)} lines ${figure(row.lines)} (${lineThreshold})  branches ${figure(row.branches)} (${branchThreshold})  ${state}`);
  }
  const below = rows.filter(row => !row.covered);
  if (below.length > 0) {
    console.error(`\n${below.map(row => row.name).join(', ')} fell below the coverage threshold.`);
    process.exit(1);
  }
});
