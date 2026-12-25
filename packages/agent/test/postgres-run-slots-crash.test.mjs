import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { PostgresAgentRunSlots, SqliteAgentDefinitions, SqliteAgentRuns, DurableAgentWorker } from '../dist/index.js';

const transaction = pool => async operation => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const value = await operation((sql, args) => client.query(sql, args));
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
const manifest = agentId => ({
  manifestVersion: 1,
  tenantId: 'tenant',
  agentId,
  name: 'Agent',
  owner: { kind: 'organization', id: 'org' },
  administrators: ['admin'],
  servicePrincipalId: 'svc',
  model: { provider: 'local', model: 'test' },
  allowedCapabilities: [],
  lifecycle: { enabled: true, maxAttempts: 3, runTimeoutMs: 60000 },
  quotas: { maxConcurrentRuns: 1, maxTokensPerRun: 100, maxRunsPerDay: 1 }
});
function killAtBarrier(schema, phase, path, agentId) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./fixtures/crash-shared-run-slot.mjs', import.meta.url)), [], {
        env: { ...process.env, APP_MIXER_TEST_SCHEMA: schema, APP_MIXER_TEST_PHASE: phase, APP_MIXER_TEST_DB: path, APP_MIXER_TEST_AGENT: agentId },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      }),
      errors = [];
    let reached = false;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(Error('Timed out waiting for slot worker'));
    }, 15000);
    child.stderr.on('data', chunk => errors.push(String(chunk)));
    child.on('message', message => {
      if (message === phase) {
        reached = true;
        child.kill('SIGKILL');
      } else if (message?.error) {
        clearTimeout(timer);
        child.kill('SIGKILL');
        reject(Error(message.error));
      }
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (!reached || signal !== 'SIGKILL') reject(Error(`Worker did not die at ${phase}: code=${code}, signal=${signal}; ${errors.join('')}`));
      else resolve();
    });
  });
}
async function waitExpired(slots, scope, token, runs) {
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    const run = runs.get(scope, 'one');
    if (!(await slots.holds(scope, 'one', token)) && (!run.leaseUntil || Date.now() >= run.leaseUntil)) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw Error('Expired slot or local lease did not become available');
}

test('shared run slots and durable runs recover after a worker is killed', { skip: !process.env.APP_MIXER_TEST_POSTGRES_URL, timeout: 45000 }, async () => {
  const schema = 'slot_crash_' + randomUUID().replaceAll('-', ''),
    url = process.env.APP_MIXER_TEST_POSTGRES_URL,
    admin = new pg.Pool({ connectionString: url }),
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }),
    dir = mkdtempSync(join(tmpdir(), 'agent-slot-crash-'));
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const slots = new PostgresAgentRunSlots({ enabled: true, query: (sql, args) => pool.query(sql, args), transaction: transaction(pool) });
    await slots.initialize();
    for (const phase of ['after-slot-acquired', 'during-execution']) {
      const agentId = phase,
        scope = { tenantId: 'tenant', agentId },
        other = { tenantId: 'other', agentId },
        path = join(dir, phase + '.db');
      let runs = new SqliteAgentRuns(path),
        definitions = new SqliteAgentDefinitions(path);
      try {
        definitions.save('tenant', manifest(agentId), 0);
        runs.create(scope, 'one', { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 60000 });
        runs.close();
        definitions.close();
        runs = undefined;
        definitions = undefined;
        await killAtBarrier(schema, phase, path, agentId);
        runs = new SqliteAgentRuns(path);
        definitions = new SqliteAgentDefinitions(path);
        let run = runs.get(scope, 'one');
        assert.equal(run.status, phase === 'during-execution' ? 'running' : 'queued');
        const row = await pool.query('SELECT token FROM app_mixer_agent_run_slots WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3', ['tenant', agentId, 'one']);
        assert.equal(row.rows.length, 1);
        const token = row.rows[0].token;
        assert.equal(await slots.holds(scope, 'one', token), true);
        await assert.rejects(slots.acquire(scope, 'rival', 'other-worker', 500, { maxConcurrentRuns: 1, maxRunsPerDay: 1 }), /quota exceeded/);
        const otherToken = await slots.acquire(other, 'foreign', 'other-worker', 10000, { maxConcurrentRuns: 1, maxRunsPerDay: 1 });
        await waitExpired(slots, scope, token, runs);
        assert.equal(await slots.holds(other, 'foreign', otherToken), true);
        await assert.rejects(slots.acquire(scope, 'rival', 'other-worker', 500, { maxConcurrentRuns: 1, maxRunsPerDay: 1 }), /quota exceeded/);
        if (phase === 'during-execution') {
          run = runs.recoverExpired(scope, 'one', run.revision);
          assert.equal(run.status, 'uncertain');
          assert.throws(() => runs.claim(scope, 'one', run.revision, 'new-worker', 500), /cannot be claimed/);
          run = runs.reconcile(scope, 'one', run.revision, 'retry');
          assert.equal(run.status, 'queued');
        }
        let calls = 0;
        const worker = new DurableAgentWorker({
          runs,
          definitions,
          workerId: 'new-worker',
          leaseMs: 3000,
          pollMs: 1000, // Also the longest that a renewal still being written may hold up a finished run before the outcome counts as uncertain.
          authorizeStart: () => true,
          sharedSlots: slots,
          verifySharedSlotAtUse: true,
          execute: async (_run, { assertLeaseAsync }) => {
            await assertLeaseAsync();
            calls++;
            return 'succeeded';
          }
        });
        assert.equal((await worker.runOnce(scope, 'one')).status, 'succeeded');
        assert.equal(calls, 1);
        assert.equal(await slots.holds(scope, 'one', token), false);
        assert.equal(await slots.holds(other, 'foreign', otherToken), true);
        await slots.release(other, 'foreign', otherToken);
      } finally {
        runs?.close();
        definitions?.close();
      }
    }
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
