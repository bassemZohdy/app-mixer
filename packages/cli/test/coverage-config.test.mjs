// FEAT-017: the coverage command, its per-package thresholds and the CI step that runs it stay wired together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageReport } from '../../../scripts/coverage-report.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const packages = readFileSync(root + 'package.json', 'utf8');
const workflow = readFileSync(root + '.github/workflows/ci.yml', 'utf8');
const script = readFileSync(root + 'scripts/coverage.mjs', 'utf8');

test('FEAT-017 npm run coverage runs the coverage script', () => {
  const parsed = JSON.parse(packages);
  assert.equal(parsed.scripts.coverage, 'node scripts/coverage.mjs');
});

test('FEAT-017 CI runs the coverage command on one matrix leg', () => {
  assert.match(workflow, /run: npm run coverage\r?\n\s+if: matrix\.node == '22'/);
});

test('FEAT-017 every workspace package has a line and branch threshold and the run exits non-zero below it', () => {
  for (const name of ['core', 'cli', 'web', 'native', 'agent', 'shared']) assert.match(script, new RegExp(`^\\s{2}${name}: \\{ lines: \\d+, branches: \\d+ \\}`, 'm'), name + ' threshold');
  assert.match(script, /process\.exit\(1\)/);
  assert.match(script, /fell below the coverage threshold/);
});

test('FIX-067 a coverage file that broke off when its process was killed does not fail the report', () => {
  const files = mkdtempSync(join(tmpdir(), 'app-mixer-coverage-files-')),
    shared = new URL('../../shared/dist/index.js', import.meta.url).href;
  try {
    const whole = spawnSync(process.execPath, ['--input-type=module', '-e', `await import('${shared}')`], { env: { ...process.env, NODE_V8_COVERAGE: files } });
    assert.equal(whole.status, 0, String(whole.stderr));
    writeFileSync(join(files, 'coverage-4242-1766627000000-0.json'), '{"result":[{"scriptId":"1"');
    const { totals, brokenOff } = coverageReport(files);
    assert.equal(brokenOff, 1);
    assert.ok(totals.get('shared').lineHits > 0);
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
});
