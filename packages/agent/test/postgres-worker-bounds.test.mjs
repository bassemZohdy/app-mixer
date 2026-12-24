import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { SqliteAgentDefinitions } from '../dist/index.js';
import { PostgresAgentTriggerFoundation } from '../dist/postgres/postgres-trigger-foundation.js';
import { PostgresAgentRunLifecycleFoundation } from '../dist/postgres/postgres-run-lifecycle-foundation.js';
import { PostgresAgentActionJournalFoundation } from '../dist/postgres/postgres-action-journal-foundation.js';
import { PostgresAgentTokenBudgetFoundation } from '../dist/postgres/postgres-token-budget-foundation.js';
import { PostgresAgentCheckpointerFoundation } from '../dist/postgres/postgres-checkpointer-foundation.js';
import { PostgresAgentApprovalsFoundation } from '../dist/postgres/postgres-agent-approvals-foundation.js';
import { PostgresAgentWorkerFoundation } from '../dist/postgres/postgres-worker-foundation.js';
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

test('shared worker bounds stalled startup, execution and renewal', { skip: !process.env.APP_MIXER_TEST_POSTGRES_URL, timeout: 60000 }, async () => {
  const schema = 'shared_worker_bounds_' + randomUUID().replaceAll('-', ''),
    url = process.env.APP_MIXER_TEST_POSTGRES_URL,
    admin = new pg.Pool({ connectionString: url }),
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }),
    scope = { tenantId: 'tenant', agentId: 'agent' },
    config = { query: (sql, args) => pool.query(sql, args), transaction: transaction(pool) },
    definitions = new SqliteAgentDefinitions(':memory:');
  let releaseAuth, releaseExecute, releaseRenew, releaseSilent;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const triggers = new PostgresAgentTriggerFoundation(config),
      runs = new PostgresAgentRunLifecycleFoundation(config);
    await triggers.initialize();
    await runs.initialize();
    const bootstrap = { ...config, scope, runId: 'bootstrap', leaseToken: 'bootstrap' };
    await new PostgresAgentActionJournalFoundation(bootstrap).initialize();
    await new PostgresAgentTokenBudgetFoundation({ ...bootstrap, maxTokens: 100 }).initialize();
    await new PostgresAgentCheckpointerFoundation(bootstrap).initialize();
    await new PostgresAgentApprovalsFoundation({ ...config, scope, runId: 'bootstrap', authorize: () => true }).initialize();
    definitions.save(
      'tenant',
      {
        manifestVersion: 1,
        tenantId: 'tenant',
        agentId: 'agent',
        name: 'Agent',
        owner: { kind: 'organization', id: 'org' },
        administrators: ['admin'],
        servicePrincipalId: 'service',
        model: { provider: 'local', model: 'test' },
        allowedCapabilities: [],
        lifecycle: { enabled: true, maxAttempts: 3, runTimeoutMs: 1000 },
        quotas: { maxConcurrentRuns: 3, maxTokensPerRun: 100, maxRunsPerDay: 10 }
      },
      0
    );
    const add = async eventId =>
      (
        await triggers.enqueue(
          scope,
          { sourceId: 'manual', principalId: 'person', eventId, eventType: 'manual', payload: {} },
          { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 60000, maxPending: 10 }
        )
      ).runId;
    let authEntered;
    const authGate = new Promise(resolve => (releaseAuth = resolve)),
      authReady = new Promise(resolve => (authEntered = resolve));
    let blockAuth = true;
    const startup = new PostgresAgentWorkerFoundation({
        runs,
        definitions,
        workerId: 'startup',
        leaseMs: 5000,
        pollMs: 100,
        startupCallbackTimeoutMs: 100,
        maxPendingStartupCallbacks: 1,
        authorizeStart: async () => {
          if (blockAuth) {
            authEntered();
            await authGate;
          }
          return true;
        },
        execute: async () => 'succeeded'
      }),
      startRun = await add('startup'),
      first = startup.runOnce(scope, startRun);
    await authReady;
    await assert.rejects(first, /startup callback unavailable/);
    assert.equal((await runs.get(scope, startRun)).status, 'queued');
    await assert.rejects(startup.runOnce(scope, startRun), /Shared run read unavailable/);
    blockAuth = false;
    releaseAuth();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await startup.runOnce(scope, startRun)).status, 'succeeded');
    let executeEntered, observedSignal;
    const executeGate = new Promise(resolve => (releaseExecute = resolve)),
      executeReady = new Promise(resolve => (executeEntered = resolve));
    let blockExecute = true;
    const bounded = new PostgresAgentWorkerFoundation({
        runs,
        definitions,
        workerId: 'bounded',
        leaseMs: 5000,
        pollMs: 100,
        authorizeStart: () => true,
        execute: async (_run, context) => {
          if (blockExecute) {
            observedSignal = context.signal;
            executeEntered();
            await executeGate;
          }
          return 'succeeded';
        }
      }),
      stalled = await add('stalled'),
      second = await add('second'),
      pending = bounded.runOnce(scope, stalled);
    await executeReady;
    assert.equal((await pending).status, 'uncertain');
    assert.equal(observedSignal.aborted, true);
    await assert.rejects(bounded.runOnce(scope, second), /execution capacity unavailable/);
    blockExecute = false;
    releaseExecute();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await bounded.runOnce(scope, second)).status, 'succeeded');
    let renewEntered;
    const renewReady = new Promise(resolve => (renewEntered = resolve)),
      renewGate = new Promise(resolve => (releaseRenew = resolve)),
      delayedRuns = new PostgresAgentRunLifecycleFoundation({
        ...config,
        transaction: async operation =>
          transaction(pool)(query =>
            operation(async (sql, args) => {
              if (sql.startsWith('UPDATE app_mixer_shared_runs SET revision=revision+1,lease_until=')) {
                renewEntered();
                await renewGate;
              }
              return query(sql, args);
            })
          )
      }),
      delayedRun = await add('renew'),
      renewWorker = new PostgresAgentWorkerFoundation({
        runs: delayedRuns,
        definitions,
        workerId: 'renew',
        leaseMs: 5000,
        pollMs: 50,
        authorizeStart: () => true,
        execute: async () => {
          await renewReady;
          return 'succeeded';
        }
      }),
      renewPending = renewWorker.runOnce(scope, delayedRun);
    await renewReady;
    await assert.rejects(renewPending, /lease renewal uncertain/);
    releaseRenew();
    await transaction(pool)(query => query('SELECT revision FROM app_mixer_shared_runs WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 FOR UPDATE', [scope.tenantId, scope.agentId, delayedRun]));
    const current = await runs.get(scope, delayedRun);
    assert.equal(current.status, 'running');
    await pool.query('UPDATE app_mixer_shared_runs SET lease_until=(extract(epoch from clock_timestamp())*1000)::bigint-1 WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3', [
      scope.tenantId,
      scope.agentId,
      delayedRun
    ]);
    assert.equal((await runs.recoverExpired(scope, delayedRun, current.revision)).status, 'uncertain');
    // FIX-063: when the database stops answering, the execution is stopped as soon as its lease has ended, not at the run timeout (1 second).
    const silentGate = new Promise(resolve => (releaseSilent = resolve)),
      silentRuns = new PostgresAgentRunLifecycleFoundation(config);
    silentRuns.renew = () => silentGate;
    let stoppedAfter;
    const silentWorker = new PostgresAgentWorkerFoundation({
      runs: silentRuns,
      definitions,
      workerId: 'silent',
      leaseMs: 300,
      pollMs: 50,
      authorizeStart: () => true,
      execute: (_run, context) => {
        const started = performance.now();
        return new Promise(resolve =>
          context.signal.addEventListener('abort', () => {
            stoppedAfter = performance.now() - started;
            resolve('uncertain');
          })
        );
      }
    });
    // With renewals that are answered, a run lasts longer than one lease.
    const renewedWorker = new PostgresAgentWorkerFoundation({
      runs,
      definitions,
      workerId: 'renewed',
      leaseMs: 500,
      pollMs: 100,
      authorizeStart: () => true,
      execute: (_run, context) =>
        new Promise(resolve => {
          setTimeout(() => resolve('succeeded'), 800);
          context.signal.addEventListener('abort', () => resolve('uncertain'));
        })
    });
    const [silentRun, renewedRun] = [await add('silent'), await add('renewed')],
      renewed = renewedWorker.runOnce(scope, renewedRun);
    await assert.rejects(silentWorker.runOnce(scope, silentRun), /lease renewal uncertain/);
    assert.ok(stoppedAfter < 800, `stopped after ${stoppedAfter} ms`);
    assert.equal((await renewed).status, 'succeeded');
  } finally {
    releaseAuth?.();
    releaseExecute?.();
    releaseRenew?.();
    releaseSilent?.();
    definitions.close();
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
