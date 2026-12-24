// Several processes that start together and open the same, still missing, SQLite file must all succeed. Switching a new
// database to WAL mode can fail with "database is locked" without waiting for the busy timeout, so opening retries it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as agent from '../dist/index.js';
import { walCommits } from '../../shared/test/fixtures/wal-commits.mjs';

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

const scope = { tenantId: 'tenant', agentId: 'agent' },
  run = { scope, runId: 'run', leaseToken: 'lease' },
  authorize = () => true;
/** Each store, how it is opened, and the stores that must have created their tables in the file before. */
const stores = {
  SqliteAgentActionJournal: [path => new agent.SqliteAgentActionJournal(path, run)],
  SqliteAgentApprovals: [path => new agent.SqliteAgentApprovals(path, { scope, runId: 'run', authorize })],
  SqliteAgentCheckpointer: [path => new agent.SqliteAgentCheckpointer(path, run)],
  SqliteAgentDefinitions: [path => new agent.SqliteAgentDefinitions(path)],
  SqliteAgentDelegations: [path => new agent.SqliteAgentDelegations(path, { scope, runId: 'run', authorize })],
  SqliteAgentMemory: [path => new agent.SqliteAgentMemory(path, { enabled: true, maxTtlMs: 60000, maxEntries: 10, authorize })],
  SqliteAgentNoticeDelivery: [path => new agent.SqliteAgentNoticeDelivery(path, { scope, authorize }), 'SqliteAgentNotices'],
  SqliteAgentNoticeReceiver: [path => new agent.SqliteAgentNoticeReceiver(path, { scope, maxPending: 10, authorize })],
  SqliteAgentNotices: [path => new agent.SqliteAgentNotices(path, { scope, authorize })],
  SqliteAgentRuns: [path => new agent.SqliteAgentRuns(path)],
  SqliteAgentSchedules: [path => new agent.SqliteAgentSchedules(path), 'SqliteAgentRuns', 'SqliteAgentTriggers'],
  SqliteAgentTokenBudget: [path => new agent.SqliteAgentTokenBudget(path, { ...run, maxTokens: 100 })],
  SqliteAgentTriggers: [path => new agent.SqliteAgentTriggers(path), 'SqliteAgentRuns']
};
/** These read, or change, tables that the stores above have created. */
const others = [
  'SqliteAgentActionRecoveryDiscovery',
  'SqliteAgentBudgetRecoveryDiscovery',
  'SqliteAgentExpiryHistory',
  'SqliteAgentLeaseRecoveryHistory',
  'SqliteAgentRunControlHistory',
  'SqliteAgentRunHistory',
  'SqliteAgentRunMetrics',
  'SqliteAgentScheduleHistory',
  'SqliteAgentScheduleMetrics',
  'SqliteAgentTriggerRetention',
  'SqliteAgentWakeupRetention',
  'SqliteTriggerRetentionMetrics',
  'SqliteWakeupRetentionMetrics'
];

// Every commit waits for the disk. One commit per statement kept the lock for longer than the busy timeout on a slow disk, seen on Windows CI.
test('FIX-062 every SQLite store creates its tables in one commit', () => {
  assert.deepEqual(
    Object.keys(agent)
      .filter(name => name.startsWith('Sqlite'))
      .sort(),
    [...Object.keys(stores), ...others].sort(),
    'every exported SQLite store has a case here'
  );
  const dir = mkdtempSync(join(tmpdir(), 'app-mixer-open-runs-')),
    counts = {};
  try {
    for (const [name, [open, ...before]] of Object.entries(stores)) {
      const path = join(dir, name + '.sqlite');
      for (const other of before) stores[other][0](path).close();
      const store = open(path);
      counts[name] = walCommits(path);
      store.close();
    }
    assert.deepEqual(counts, Object.fromEntries(Object.keys(stores).map(name => [name, 1])));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
