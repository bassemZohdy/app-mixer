// Several processes that start together and open the same, still missing, SQLite file must all succeed. Switching a new
// database to WAL mode can fail with "database is locked" without waiting for the busy timeout, so opening retries it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteAgentRuns } from '../dist/index.js';

const worker = fileURLToPath(new URL('./fixtures/open-runs-worker.mjs', import.meta.url));
const start = path => {
  const child = fork(worker, [path], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  child.output = '';
  child.exited = new Promise(resolve => child.once('exit', resolve));
  child.stderr.on('data', chunk => (child.output += chunk));
  child.report = new Promise(resolve => {
    child.loaded = new Promise(ready =>
      child.on('message', message => {
        if (message.type === 'loaded') ready();
        else resolve(message);
      })
    );
    child.on('exit', code => resolve({ type: 'failed', message: `exited with ${code}: ${child.output.slice(-300)}` }));
  });
  return child;
};

test('processes opening the same new run registry at the same moment all succeed', { timeout: 240000 }, async () => {
  const failures = [];
  for (let round = 0; round < 15; round++) {
    const dir = mkdtempSync(join(tmpdir(), 'app-mixer-open-runs-')),
      children = Array.from({ length: 4 }, () => start(join(dir, 'runs.sqlite')));
    try {
      await Promise.all(children.map(child => child.loaded));
      children.forEach(child => child.send('go'));
      for (const result of await Promise.all(children.map(child => child.report))) if (result.type !== 'opened') failures.push(`round ${round}: ${result.message}`);
    } finally {
      // A worker exits itself right after it reports. Wait for that instead of killing it: SIGKILL during the exit leaves a
      // truncated V8 coverage file, and node --experimental-test-coverage then fails the whole run. Kill only a worker that hangs.
      await Promise.all(
        children.map(async child => {
          const hung = setTimeout(() => child.kill('SIGKILL'), 10000);
          await child.exited;
          clearTimeout(hung);
        })
      );
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
  assert.deepEqual(failures, []);
});

// Every commit waits for the disk. One commit per statement kept the lock for longer than the busy timeout on a slow disk, seen on Windows CI.
test('FIX-061 opening a new run registry commits once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-mixer-open-runs-')),
    path = join(dir, 'runs.sqlite');
  let runs;
  try {
    runs = new SqliteAgentRuns(path);
    // The last frame of each transaction in the write-ahead log carries the size of the database.
    const log = readFileSync(`${path}-wal`),
      frame = 24 + log.readUInt32BE(8);
    let commits = 0;
    for (let at = 32; at + frame <= log.length; at += frame) if (log.readUInt32BE(at + 4) > 0) commits++;
    assert.equal(commits, 1);
  } finally {
    runs?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
