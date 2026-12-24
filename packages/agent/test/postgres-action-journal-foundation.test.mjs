import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresAgentTriggerFoundation } from '../dist/postgres/postgres-trigger-foundation.js';
import { PostgresAgentRunLifecycleFoundation } from '../dist/postgres/postgres-run-lifecycle-foundation.js';
import { PostgresAgentActionJournalFoundation } from '../dist/postgres/postgres-action-journal-foundation.js';
import { PostgresAgentApprovalsFoundation } from '../dist/postgres/postgres-agent-approvals-foundation.js';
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

test('shared journal fences dispatch and reconciles uncertain outcomes', { skip: !process.env.APP_MIXER_TEST_POSTGRES_URL, timeout: 60000 }, async () => {
  const schema = 'shared_action_' + randomUUID().replaceAll('-', ''),
    url = process.env.APP_MIXER_TEST_POSTGRES_URL,
    admin = new pg.Pool({ connectionString: url }),
    a = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }),
    b = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }),
    config = pool => ({ query: (sql, args) => pool.query(sql, args), transaction: transaction(pool) }),
    scope = { tenantId: 'tenant', agentId: 'agent' },
    other = { ...scope, tenantId: 'other' };
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const triggers = new PostgresAgentTriggerFoundation(config(a)),
      runs = new PostgresAgentRunLifecycleFoundation(config(a));
    await triggers.initialize();
    await runs.initialize();
    const add = async (s, eventId) => {
      const { runId } = await triggers.enqueue(
        s,
        { sourceId: 'manual', principalId: 'person', eventId, eventType: 'manual', payload: {} },
        { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 60000, maxPending: 10 }
      );
      return { runId, claim: await runs.claim(s, runId, 1, 'worker', 30000, 10) };
    };
    const { runId, claim } = await add(scope, 'one'),
      journal = new PostgresAgentActionJournalFoundation({ ...config(a), scope, runId, leaseToken: claim.leaseToken }),
      second = new PostgresAgentActionJournalFoundation({ ...config(b), scope, runId, leaseToken: claim.leaseToken });
    await journal.initialize();
    await second.initialize();
    await new PostgresAgentApprovalsFoundation({ ...config(a), scope, runId, authorize: () => true }).initialize();
    let calls = 0;
    const send = async (input, key) => {
      calls++;
      assert.ok(key);
      return { received: input };
    };
    assert.deepEqual(await journal.invoke('a', 'send', { n: 1 }, 3, send), { received: { n: 1 } });
    assert.deepEqual(await second.invoke('a', 'send', { n: 1 }, 3, send), { received: { n: 1 } });
    assert.equal(calls, 1);
    await assert.rejects(second.invoke('a', 'send', { n: 2 }, 3, send), /identity conflict/);
    await assert.rejects(second.invoke('approval', 'send', {}, 3, send, true), /Approval required/);
    let entered, release;
    const ready = new Promise(resolve => (entered = resolve)),
      gate = new Promise(resolve => (release = resolve)),
      pending = journal.invoke('race', 'send', {}, 3, async () => {
        entered();
        await gate;
        return 'done';
      });
    await ready;
    await assert.rejects(second.invoke('race', 'send', {}, 3, send), /requires reconciliation/);
    release();
    assert.equal(await pending, 'done');
    let effect;
    await assert.rejects(
      journal.invoke('uncertain', 'send', { x: 1 }, 3, async (_input, key) => {
        effect = key;
        throw Error('lost response');
      }),
      /outcome uncertain/
    );
    assert.equal((await journal.get('uncertain')).status, 'uncertain');
    // FIX-063: the database has recorded the action, but its answer arrives after the lease has ended (as when a partition heals), so nothing is sent.
    const late = await triggers.enqueue(
        scope,
        { sourceId: 'manual', principalId: 'person', eventId: 'late', eventType: 'manual', payload: {} },
        { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 60000, maxPending: 10 }
      ),
      short = await runs.claim(scope, late.runId, 1, 'worker', 300, 10),
      delayed = new PostgresAgentActionJournalFoundation({
        ...config(a),
        transaction: async operation => {
          const value = await transaction(a)(operation);
          await new Promise(resolve => setTimeout(resolve, 400));
          return value;
        },
        scope,
        runId: late.runId,
        leaseToken: short.leaseToken
      }),
      before = calls;
    await assert.rejects(delayed.invoke('late', 'send', {}, 3, send), error => error.message === 'Action outcome uncertain' && error.cause.message === 'Action lease unavailable');
    assert.equal(calls, before);
    assert.equal((await delayed.get('late')).status, 'dispatching', 'whoever recovers the run decides what happened');
    await assert.rejects(second.invoke('uncertain', 'send', { x: 1 }, 3, send), /requires reconciliation/);
    await a.query('UPDATE app_mixer_shared_runs SET lease_until=(extract(epoch from clock_timestamp())*1000)::bigint-1 WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3', [
      scope.tenantId,
      scope.agentId,
      runId
    ]);
    await runs.recoverExpired(scope, runId, claim.revision, { principalId: 'operator', reference: 'case' });
    assert.equal(
      await second.reconcileWith(
        'uncertain',
        async request => {
          assert.equal(request.action.idempotencyKey, effect);
          return { outcome: 'applied', result: { ok: true } };
        },
        { principalId: 'operator', reference: 'case' }
      ),
      'applied'
    );
    assert.equal((await journal.get('uncertain')).status, 'succeeded');
    assert.equal((await a.query('SELECT count(*)::int AS n FROM app_mixer_shared_action_reconciliations')).rows[0].n, 1);
    await assert.rejects(a.query('DELETE FROM app_mixer_shared_action_reconciliations'), /immutable/);
    const foreign = await add(other, 'one'),
      foreignJournal = new PostgresAgentActionJournalFoundation({ ...config(b), scope: other, runId: foreign.runId, leaseToken: foreign.claim.leaseToken });
    assert.equal(await foreignJournal.get('a'), undefined);
    const lockRun = await add(scope, 'lock'),
      lockJournal = new PostgresAgentActionJournalFoundation({ ...config(a), scope, runId: lockRun.runId, leaseToken: lockRun.claim.leaseToken }),
      client = await b.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT run_id FROM app_mixer_shared_runs WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 FOR UPDATE', [scope.tenantId, scope.agentId, lockRun.runId]);
      const later = lockJournal.invoke('blocked', 'send', {}, 3, send);
      await new Promise(resolve => setTimeout(resolve, 50));
      await client.query('UPDATE app_mixer_shared_runs SET lease_until=(extract(epoch from clock_timestamp())*1000)::bigint-1 WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3', [
        scope.tenantId,
        scope.agentId,
        lockRun.runId
      ]);
      await client.query('COMMIT');
      await assert.rejects(later, /lease unavailable/);
      assert.equal(await lockJournal.get('blocked'), undefined);
    } finally {
      client.release();
    }
  } finally {
    await a.end();
    await b.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
