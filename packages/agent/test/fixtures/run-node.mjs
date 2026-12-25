// One run "node": its own process and PostgreSQL pool running a PostgresRunSupervisor. It recovers runs whose lease
// expired (verifying each interrupted action against the effect server instead of replaying it) and executes queued
// runs of three journaled actions, until told to stop (drain) or killed. `effects` is the URL of a local effect server, or
// `github:<relay port, or 0 for none>:<batch>` for labels created through the real GitHub API.
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { PostgresAgentRuns, PostgresRunSupervisor } from '../../dist/index.js';
import { githubProvider, settleMs } from '../../../core/test/fixtures/github-provider.mjs';
const [url, schema, nodeId, effects, concurrency = '4', timeoutMs] = process.argv.slice(2),
  scope = { tenantId: 'tenant', agentId: 'agent' };
// The pool settings and the transaction function recommended in docs/durable-agent-runs.md#database-connections, with one value for all four timeouts.
const timeouts = timeoutMs && Object.fromEntries(['connectionTimeoutMillis', 'query_timeout', 'statement_timeout', 'idle_in_transaction_session_timeout'].map(name => [name, Number(timeoutMs)]));
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 4, ...timeouts });
pool.on('error', () => {}); // an idle connection lost to a database failover must not crash the node
const transaction = async operation => {
  const client = await pool.connect(),
    swallow = () => {};
  let broken;
  client.on('error', swallow);
  /* a connection lost between statements emits 'error' on the checked-out client; without a listener it would end the process */ try {
    await client.query('BEGIN');
    const result = await operation((sql, args) => client.query(sql, args));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(failure => {
      broken = failure;
    });
    throw error;
  } finally {
    client.off('error', swallow);
    client.release(broken); // a connection that cannot roll back is closed, not used again
  }
};
const localEffects = {
  async apply(input, key) {
    const response = await fetch(`${effects}/effects/${key}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-node': nodeId }, body: JSON.stringify(input) });
    if (!response.ok) throw Error('effect ' + response.status);
    return response.json();
  },
  async verify({ action }) {
    const response = await fetch(`${effects}/effects/${action.idempotencyKey}`);
    if (response.status === 404) return { outcome: 'not_applied' };
    return { outcome: 'applied', result: await response.json() };
  }
};
const githubEffects = (relayPort, batch) => {
  const github = githubProvider({ batch }),
    firstLook = new Map();
  return {
    apply: (input, key) => github.place(key, input, { ...(relayPort ? { through: relayPort } : {}), timeoutMs: 60000 }),
    // GitHub can still finish a request it received from the old worker, so "not there" counts only once the settle time has passed since the first look.
    async verify({ action, input }) {
      const placed = await github.placed(action.idempotencyKey);
      if (placed.length) return placed.length === 1 && isDeepStrictEqual(placed[0], input) ? { outcome: 'applied', result: { created: true } } : { outcome: 'unknown' };
      if (!firstLook.has(action.idempotencyKey)) firstLook.set(action.idempotencyKey, Date.now());
      return { outcome: Date.now() - firstLook.get(action.idempotencyKey) >= settleMs ? 'not_applied' : 'unknown' };
    }
  };
};
const [kind, relayPort, batch] = effects.split(':'),
  provider = kind === 'github' ? githubEffects(Number(relayPort), batch) : localEffects;
const runs = new PostgresAgentRuns({ enabled: true, query: (sql, args) => pool.query(sql, args), transaction });
const supervisor = new PostgresRunSupervisor({
  runs,
  scope,
  workerId: nodeId,
  leaseMs: 1500,
  pollMs: 50,
  recoveryGraceMs: 300,
  reviewCooldownMs: 2000,
  maxConcurrent: Number(concurrency),
  limits: { maxConcurrentRuns: 100 },
  async execute({ run, journal, signal }) {
    signal.addEventListener('abort', () => process.send({ type: 'aborted', runId: run.runId, reason: signal.reason.message, at: Date.now() }));
    for (const actionId of ['a1', 'a2', 'a3']) {
      signal.throwIfAborted();
      await journal.invoke(actionId, 'effect.apply', { runId: run.runId, actionId }, 3, (input, key) => provider.apply(input, key));
    }
    return 'succeeded';
  },
  verify: request => provider.verify(request),
  onEvent(event) {
    process.send({ ...event, at: Date.now(), type: event.type === 'settled' && event.status === 'succeeded' ? 'completed' : event.type });
  },
  onError(error) {
    process.send({ type: 'error', message: String(error?.stack ?? error) });
  }
});
process.on('message', async message => {
  if (message === 'stop') {
    await supervisor.stop();
    await pool.end();
    process.exit(0);
  }
});
process.send({ type: 'ready' });
supervisor.start();
