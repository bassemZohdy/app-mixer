// A worker is killed in the middle of an external effect, and then the PostgreSQL primary. The promoted standby still has the run with its
// action journal, token budget and checkpoints, so another worker finishes the run without repeating the effect.
// Opt-in: APP_MIXER_TEST_POSTGRES_FAILOVER=docker (a primary and a standby container) or patroni (a cluster that promotes by itself).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { AIMessage } from '@langchain/core/messages';
import { SqliteAgentDefinitions, createConfiguredAgentRun } from '../dist/index.js';
import { PostgresAgentTriggerFoundation } from '../dist/postgres/postgres-trigger-foundation.js';
import { PostgresAgentRunLifecycleFoundation } from '../dist/postgres/postgres-run-lifecycle-foundation.js';
import { PostgresAgentActionJournalFoundation } from '../dist/postgres/postgres-action-journal-foundation.js';
import { PostgresAgentTokenBudgetFoundation } from '../dist/postgres/postgres-token-budget-foundation.js';
import { PostgresAgentCheckpointerFoundation } from '../dist/postgres/postgres-checkpointer-foundation.js';
import { PostgresAgentApprovalsFoundation } from '../dist/postgres/postgres-agent-approvals-foundation.js';
import { PostgresAgentWorkerFoundation } from '../dist/postgres/postgres-worker-foundation.js';
import { failoverTests, startCluster } from '../../core/test/fixtures/postgres-cluster.mjs';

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

const skip = !failoverTests && 'set APP_MIXER_TEST_POSTGRES_FAILOVER=docker or patroni to run';
test('synchronous PostgreSQL promotion preserves a shared run and reconciles its external effect', { skip, timeout: 420000 }, async () => {
  const cluster = await startCluster(),
    { url } = cluster,
    schema = 'shared_failover_' + randomUUID().replaceAll('-', ''),
    scope = { tenantId: 'tenant', agentId: 'agent' },
    definitions = new SqliteAgentDefinitions(':memory:');
  let admin = new pg.Pool({ connectionString: url }),
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  const config = { query: (sql, args) => pool.query(sql, args), transaction: operation => transaction(pool)(operation) };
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
    await pool.query('CREATE TABLE test_effects (idempotency_key TEXT PRIMARY KEY)');
    const { runId } = await triggers.enqueue(
      scope,
      { sourceId: 'manual', principalId: 'person', eventId: 'crash', eventType: 'manual', payload: {} },
      { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 300000, maxPending: 10 }
    );
    const child = fork(fileURLToPath(new URL('./fixtures/crash-postgres-shared-worker.mjs', import.meta.url)), [], {
      env: { ...process.env, APP_MIXER_TEST_POSTGRES_URL: url, TEST_SCHEMA: schema, TEST_RUN_ID: runId },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
    let stderr = '',
      exited = false;
    child.stderr.on('data', chunk => (stderr += String(chunk)));
    const exit = new Promise(resolve =>
      child.once('exit', () => {
        exited = true;
        resolve();
      })
    );
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(`Worker did not reach dispatch barrier: ${stderr}`)), 15000);
        child.once('message', message => {
          clearTimeout(timer);
          message?.ready ? resolve() : reject(Error(String(message?.error ?? 'invalid barrier')));
        });
        child.once('exit', () => {
          clearTimeout(timer);
          reject(Error(`Worker exited before barrier: ${stderr}`));
        });
      });
      child.kill('SIGKILL');
      await exit;
    } finally {
      if (!exited) {
        child.kill('SIGKILL');
        await exit;
      }
    }
    await pool.end();
    await admin.end();
    await cluster.killPrimary();
    await cluster.promote();
    admin = new pg.Pool({ connectionString: url });
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    assert.equal((await admin.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby, false);
    let run = await runs.get(scope, runId);
    assert.equal(run.status, 'running');
    let expired;
    for (let n = 0; n < 80; n++) {
      expired = await runs.getExpiredLease(scope, runId);
      if (expired) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.ok(expired, 'lease expired after promotion');
    run = await runs.recoverExpired(scope, runId, expired.revision, { principalId: 'operator', reference: 'failover-test' });
    assert.equal(run.status, 'uncertain');
    const recoveryJournal = new PostgresAgentActionJournalFoundation({ ...config, scope, runId, leaseToken: 'expired' });
    assert.equal((await recoveryJournal.get('call-1')).status, 'dispatching');
    await recoveryJournal.markUncertain('call-1');
    await assert.rejects(runs.reconcile(scope, runId, run.revision, 'retry'), /requires reconciliation/);
    assert.equal(
      await recoveryJournal.reconcileWith(
        'call-1',
        async request => {
          const effect = await pool.query('SELECT idempotency_key FROM test_effects WHERE idempotency_key=$1', [request.action.idempotencyKey]);
          assert.equal(effect.rowCount, 1);
          return { outcome: 'applied', result: { ok: true } };
        },
        { principalId: 'operator', reference: 'case' }
      ),
      'applied'
    );
    run = await runs.reconcile(scope, runId, run.revision, 'retry');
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
        allowedCapabilities: ['send'],
        lifecycle: { enabled: true, maxAttempts: 3, runTimeoutMs: 60000 },
        quotas: { maxConcurrentRuns: 1, maxTokensPerRun: 100, maxRunsPerDay: 10 }
      },
      0
    );
    let replayed = 0,
      modelCalls = 0;
    const worker = new PostgresAgentWorkerFoundation({
      runs,
      definitions,
      workerId: 'replacement',
      leaseMs: 30000,
      pollMs: 1000,
      authorizeStart: () => true,
      execute: async (claimed, context) => {
        const bound = { ...config, scope, runId, leaseToken: claimed.leaseToken },
          journal = new PostgresAgentActionJournalFoundation(bound),
          budget = new PostgresAgentTokenBudgetFoundation({ ...bound, maxTokens: 100 }),
          saver = new PostgresAgentCheckpointerFoundation(bound),
          configured = await createConfiguredAgentRun({
            definitions,
            tenantId: 'tenant',
            agentId: 'agent',
            expectedVersion: 1,
            bindings: [{ operationId: 'send', toolName: 'send', description: 'Send' }],
            registry: {
              invoke: async () => {
                replayed++;
                throw Error('effect replayed');
              }
            },
            authorizeRun: () => true,
            authorizeCapability: () => true,
            createModel: () => ({
              invoke: async () => {
                throw Error('unlimited call');
              },
              invokeLimited: async history => {
                modelCalls++;
                assert.ok(history.some(message => message._getType() === 'tool'));
                return { message: new AIMessage('Done'), usedTokens: 10 };
              }
            }),
            actionJournal: { journal, maxAttempts: 3, prepareInput: (_op, input, key) => ({ ...input, key }) },
            tokenBudget: { budget, maxTokensPerCall: 40 },
            checkpoint: { saver, threadId: runId, resume: true },
            sharedRunLease: claimed.leaseToken
          });
        const events = [];
        for await (const event of configured.run({ threadId: 'thread', runId, messages: [{ role: 'user', content: 'ignored' }] }, { signal: context.signal })) events.push(event);
        return events.at(-1).type === 'RUN_FINISHED' ? 'succeeded' : 'uncertain';
      }
    });
    assert.equal((await worker.runOnce(scope, runId)).status, 'succeeded');
    assert.equal(replayed, 0);
    assert.equal(modelCalls, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM test_effects')).rows[0].n, 1);
  } finally {
    definitions.close();
    await Promise.allSettled([pool.end(), admin.end()]);
    await cluster.cleanup();
  }
});
