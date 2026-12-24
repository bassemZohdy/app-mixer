import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const run = promisify(execFile);
/** A workspace with the real runner and one passing test file per package. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'mixer test runner '));
  await mkdir(join(root, 'scripts'));
  for (const name of ['run-tests.mjs', 'test-file-limit.mjs']) await writeFile(join(root, 'scripts', name), await readFile(resolve('scripts', name)));
  for (const name of ['core', 'cli', 'web', 'native', 'agent', 'shared']) {
    const dir = join(root, 'packages', name, 'test');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'sample.test.mjs'), "import {test} from 'node:test';test('fixture',()=>{});\n");
    await writeFile(join(dir, 'ignored.mjs'), "throw Error('must not load');\n");
  }
  const env = { ...process.env, APP_MIXER_TEST_CONCURRENCY: '2' };
  delete env.NODE_TEST_CONTEXT;
  delete env.APP_MIXER_TEST_FILE_LIMIT_SECONDS;
  return { root, script: join(root, 'scripts', 'run-tests.mjs'), env };
}

test('test runner discovers each workspace and propagates test failures', async () => {
  const { root, script, env } = await fixture();
  try {
    const result = await run(process.execPath, [script], { cwd: tmpdir(), env });
    assert.match(result.stdout, /pass 6/);
    assert.match(result.stdout, /fail 0/);
    for (const value of ['0', '33', '01', 'x', ''])
      await assert.rejects(run(process.execPath, [script], { env: { ...env, APP_MIXER_TEST_CONCURRENCY: value } }), error => error.code === 1 && /integer from 1 to 32/.test(error.stderr));
    await writeFile(join(root, 'packages', 'core', 'test', 'sample.test.mjs'), "import {test} from 'node:test';test('fixture',()=>{throw Error('expected failure');});\n");
    await assert.rejects(run(process.execPath, [script], { env }), error => error.code === 1 && /fail 1/.test(error.stdout));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('FIX-055 a test file that never exits is stopped, named and reported, and the other files still run', { timeout: 120000 }, async () => {
  const { root, script, env } = await fixture();
  try {
    // The test itself passes; the timer it leaves behind stands for a server or child process that a timed-out test never closed.
    await writeFile(join(root, 'packages', 'core', 'test', 'sample.test.mjs'), "import {test} from 'node:test';test('fixture',()=>{setInterval(()=>{},1000);});\n");
    const failure = await run(process.execPath, [script], { env: { ...env, APP_MIXER_TEST_FILE_LIMIT_SECONDS: '5' }, timeout: 100000 }).then(
      () => assert.fail('a run with a file that never exits must fail'),
      error => error
    );
    assert.equal(failure.code, 1, 'the run ended by itself');
    // The runner's output doubles the backslashes of a Windows path.
    assert.match(failure.stdout, /packages[/\\]+core[/\\]+test[/\\]+sample\.test\.mjs was still running after 5 seconds and was stopped\. Still open: .*Timeout/);
    assert.match(failure.stdout, /not ok \d+ - .*core.*sample\.test\.mjs|✖ .*core.*sample\.test\.mjs/);
    assert.match(failure.stdout, /pass 6/, 'every test passed, the five other files included');
    for (const value of ['0', '1.5', '100000', 'x', ''])
      await assert.rejects(
        run(process.execPath, [script], { env: { ...env, APP_MIXER_TEST_FILE_LIMIT_SECONDS: value } }),
        error => error.code === 1 && /whole number of seconds from 1 to 99999/.test(error.stderr)
      );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('FIX-055 the file limit is longer than any limit a test sets itself and shorter than any CI job that runs the suite', async () => {
  const limit = Number(/APP_MIXER_TEST_FILE_LIMIT_SECONDS \?\? '(\d+)'/.exec(await readFile(resolve('scripts/test-file-limit.mjs'), 'utf8'))[1]);
  let longest = 0;
  for (const name of ['core', 'cli', 'web', 'native', 'agent', 'shared']) {
    const dir = resolve('packages', name, 'test');
    for (const file of (await readdir(dir)).filter(entry => entry.endsWith('.test.mjs')))
      for (const match of (await readFile(join(dir, file), 'utf8')).matchAll(/\btimeout: (\d+)/g)) longest = Math.max(longest, Number(match[1]) / 1000);
  }
  assert.ok(longest >= 300, 'the declared limits were found');
  assert.ok(limit > longest, `${limit} s is longer than the longest limit a test sets, ${longest} s`);
  const jobs = [];
  for (const file of await readdir(resolve('.github/workflows')))
    for (const job of (await readFile(resolve('.github/workflows', file), 'utf8')).split(/^(?= {2}[\w-]+:$)/m))
      if (/run: npm (test|run coverage)\b/.test(job)) jobs.push({ file, minutes: Number(/^ {4}timeout-minutes: (\d+)$/m.exec(job)?.[1]) });
  assert.ok(jobs.length >= 3, 'the jobs that run the suite were found');
  // The hanging file can start a few minutes into the job, so a job needs more than the bare limit to report it.
  for (const { file, minutes } of jobs) assert.ok(minutes * 60 >= limit + 600, `${file}: ${minutes} minutes leave room to report a file stopped after ${limit} s`);
});
