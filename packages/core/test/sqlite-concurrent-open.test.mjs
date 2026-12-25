// Several processes that start together and open the same, still missing, SQLite file must all succeed. Switching a new
// database to WAL mode can fail with "database is locked" without waiting for the busy timeout, so opening retries it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../dist/index.js';
import { walCommits } from '../../shared/test/fixtures/wal-commits.mjs';

const worker = fileURLToPath(new URL('./fixtures/open-store-worker.mjs', import.meta.url));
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

test('processes opening the same new store at the same moment all succeed', { timeout: 240000 }, async () => {
  const failures = [];
  for (let round = 0; round < 15; round++) {
    const dir = mkdtempSync(join(tmpdir(), 'app-mixer-open-')),
      children = Array.from({ length: 4 }, () => start(join(dir, 'definitions.sqlite')));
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

const { SqliteApplicationStore } = core,
  initial = { id: 'demo', schemaVersion: 1, revision: 0, pages: [] };
const stores = {
  SqliteApplicationStore: path => new SqliteApplicationStore(path, initial),
  SqliteCapabilityAudit: path => new core.SqliteCapabilityAudit(path),
  SqliteDataProvider: path => new core.SqliteDataProvider(path),
  SqliteJwtRevocations: path => new core.SqliteJwtRevocations(path, { issuer: 'https://issuer.example' }),
  SqliteOfflineQueue: path => new core.SqliteOfflineQueue(path, { enabled: true, maxAttempts: 3, retryDelayMs: 0 }),
  SqlitePromotionSigningAudit: path => new core.SqlitePromotionSigningAudit(path),
  SqliteRemoteRollout: path =>
    new core.SqliteRemoteRollout(
      path,
      {
        rolloutConfig: { safe: true, applicationId: 'app', sourceEnvironment: 'staging', targetEnvironment: 'production' },
        rolloutRepository: { getPublished() {}, getPromotionFloor() {} }
      },
      { tenantId: 'tenant', principalId: 'operator' }
    ),
  SqliteStagedOperations: path => new core.SqliteStagedOperations(path)
};

// Every commit waits for the disk. One commit per statement kept the lock for longer than the busy timeout on a slow disk, seen on Windows CI.
test('FIX-062 every SQLite store creates its tables in one commit', () => {
  assert.deepEqual(
    Object.keys(core)
      .filter(name => name.startsWith('Sqlite'))
      .sort(),
    Object.keys(stores),
    'every exported SQLite store has a case here'
  );
  const dir = mkdtempSync(join(tmpdir(), 'app-mixer-open-')),
    counts = {};
  try {
    for (const [name, open] of Object.entries(stores)) {
      const path = join(dir, name + '.sqlite'),
        store = open(path);
      counts[name] = walCommits(path);
      store.close();
    }
    assert.deepEqual(counts, Object.fromEntries(Object.keys(stores).map(name => [name, 1])));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('FIX-061 opening a store waits for a lock that outlasts one busy timeout', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-mixer-open-')),
    path = join(dir, 'definitions.sqlite');
  const holder = new Worker(
    `const { DatabaseSync } = require('node:sqlite'), { parentPort, workerData } = require('node:worker_threads');
    const db = new DatabaseSync(workerData);
    db.exec('PRAGMA journal_mode=WAL;BEGIN IMMEDIATE');
    parentPort.postMessage('locked');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, 6500);`,
    { eval: true, workerData: path }
  );
  const exited = new Promise(resolve => holder.once('exit', resolve));
  let store;
  try {
    await new Promise((resolve, reject) => holder.once('message', resolve).once('error', reject));
    const started = Date.now();
    store = new SqliteApplicationStore(path, initial);
    assert.ok(Date.now() - started > 5000, 'the lock was held for longer than the busy timeout');
    assert.deepEqual(store.getDraft(), initial);
  } finally {
    store?.close();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
