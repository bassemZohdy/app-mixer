// Kubernetes test for scheduling durable-run workers: a replicated Deployment of PostgresRunSupervisor workers
// shares one PostgreSQL run registry. A worker is crashed mid-run and the Deployment is rolled (run-supervisor.sh), or a
// node is killed or cut off from the network (node-failure.sh); every run must finish with each external effect applied exactly once.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PostgresAgentRuns, PostgresRunSupervisor } from '../../../../packages/agent/dist/index.js';

const command = process.argv[2],
  scope = { tenantId: 'tenant', agentId: 'agent' },
  effects = process.env.TEST_EFFECTS ?? 'http://agent-run-effects:3000';
// The pool settings and the transaction function recommended in docs/durable-agent-runs.md#database-connections, for a lease of 6 seconds.
const connect = () => {
  const pool = new pg.Pool({
    connectionString: process.env.TEST_POSTGRES ?? 'postgresql://appmixer:test-only-password@agent-memory-postgres:5432/appmixer_test',
    max: 8,
    connectionTimeoutMillis: 1500,
    query_timeout: 1900,
    statement_timeout: 1500,
    idle_in_transaction_session_timeout: 1500
  });
  pool.on('error', () => {});
  return pool;
};
const registry = pool =>
  new PostgresAgentRuns({
    enabled: true,
    query: (sql, args) => pool.query(sql, args),
    transaction: async operation => {
      const client = await pool.connect(),
        ignore = () => {};
      let broken;
      client.on('error', ignore);
      try {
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
        client.off('error', ignore);
        client.release(broken);
      }
    }
  });

if (command === 'effects') {
  // The external system: applies every request it receives (no deduplication) and replies 300 ms later. POST /withhold/<pod> makes it
  // apply that pod's next effect without ever replying, so the worker stays in the middle of that run until the test stops it: it then
  // certainly dies after an effect was applied and before it learned the result.
  const applied = new Map(),
    applications = [],
    withholding = new Map();
  createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname,
      json = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (request.method === 'GET' && path === '/stats') return json(200, { applications, withheld: [...withholding].filter(([, done]) => done).map(([pod]) => pod) });
    if (request.method === 'POST' && path.startsWith('/withhold/')) {
      const pod = decodeURIComponent(path.slice('/withhold/'.length));
      if (!withholding.has(pod)) withholding.set(pod, false);
      return json(200, {});
    }
    const key = decodeURIComponent(path.slice('/effects/'.length));
    if (request.method === 'GET') return applied.has(key) ? json(200, applied.get(key)) : json(404, {});
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body),
      effect = { applied: true, ...input },
      by = request.headers['x-node'];
    applications.push({ key, ...input, by });
    applied.set(key, effect);
    if (withholding.get(by) === false) return withholding.set(by, true);
    setTimeout(() => {
      if (!response.destroyed) json(200, effect);
    }, 300);
  }).listen(3000, '0.0.0.0');
} else if (command === 'pod') {
  // PID 1 of a worker container: forwards SIGTERM to the worker and exits with it, so killing the worker process
  // is a crash that the container restart policy recovers, while deleting the pod is a graceful drain.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'worker'], { stdio: 'inherit' });
  writeFileSync('/tmp/worker.pid', String(child.pid));
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  child.on('exit', (code, signal) => {
    console.log(`worker exited code=${code} signal=${signal}`);
    process.exit(code ?? 137);
  });
} else if (command === 'worker') {
  const pool = connect(),
    runs = registry(pool),
    workerId = process.env.HOSTNAME ?? 'worker',
    log = event => console.log(JSON.stringify({ ...event, worker: workerId, at: Date.now() }));
  const supervisor = new PostgresRunSupervisor({
    runs,
    scope,
    workerId,
    leaseMs: 6000,
    pollMs: 200,
    recoveryGraceMs: 2000,
    maxConcurrent: 2,
    limits: { maxConcurrentRuns: 100 },
    async execute({ run, journal, signal }) {
      signal.addEventListener('abort', () => log({ type: 'aborted', runId: run.runId, reason: signal.reason.message }));
      for (const actionId of ['a1', 'a2', 'a3']) {
        signal.throwIfAborted();
        await journal.invoke(actionId, 'effect.apply', { runId: run.runId, actionId }, 3, async (input, key) => {
          const response = await fetch(`${effects}/effects/${key}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-node': workerId },
            body: JSON.stringify(input),
            signal
          });
          if (!response.ok) throw Error('effect ' + response.status);
          return response.json();
        });
      }
      return 'succeeded';
    },
    async verify(request) {
      const response = await fetch(`${effects}/effects/${encodeURIComponent(request.action.idempotencyKey)}`);
      if (response.status === 404) return { outcome: 'not_applied' };
      if (!response.ok) return { outcome: 'unknown' };
      return { outcome: 'applied', result: await response.json() };
    },
    onEvent: log,
    onError: error => console.error('supervisor error', error)
  });
  process.on('SIGTERM', async () => {
    console.log('draining');
    await supervisor.stop();
    await pool.end();
    console.log('drained');
    process.exit(0);
  });
  supervisor.start();
  console.log('worker started ' + workerId);
} else {
  const pool = connect(),
    runs = registry(pool);
  try {
    const all = async () =>
      (await pool.query('SELECT run_id,status,attempts,lease_owner FROM app_mixer_agent_runs WHERE tenant_id=$1 AND agent_id=$2 ORDER BY run_id', [scope.tenantId, scope.agentId])).rows;
    if (command === 'setup' || command === 'more') {
      // `setup <count>` creates the first runs, `more <count>` further ones up to that number.
      await runs.initialize(); // Idempotent: a retry after a partial first attempt skips the runs that already exist instead of failing on them.
      for (let i = 1; i <= Number(process.argv[3]); i++)
        try {
          await runs.create(scope, 'run-' + String(i).padStart(3, '0'), { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 3600000 });
        } catch (error) {
          if (!(await runs.get(scope, 'run-' + String(i).padStart(3, '0')).catch(() => undefined))) throw error;
        }
      const starting = await all();
      if (command === 'setup' && (starting.length !== Number(process.argv[3]) || starting.some(row => row.status !== 'queued'))) throw Error('Setup found runs that are not freshly queued');
    } else if (command === 'holding') {
      // Succeeds once the worker is in the middle of a run that it cannot finish. Seeing a run in the registry is not enough: a run lasts about a
      // second, so the worker could finish it, and be between two runs, by the time the test stops it.
      const owner = process.argv[3];
      await fetch(`${effects}/withhold/${encodeURIComponent(owner)}`, { method: 'POST' });
      const { withheld } = await (await fetch(effects + '/stats')).json();
      if (!withheld.includes(owner) || !(await all()).some(run => run.status === 'running' && run.lease_owner === owner)) process.exit(1);
    } else if (command === 'done') {
      const rows = await all(),
        counts = {};
      for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
      console.log(JSON.stringify(counts));
      if (rows.some(row => row.status !== 'succeeded')) process.exit(1);
    } else if (command === 'takeover') {
      // Reads the logs of the workers. The one that was cut off (its pod name is given) must have stopped its runs by its own clock before another worker took them over.
      const pod = process.argv[3];
      let text = '';
      for await (const chunk of process.stdin) text += chunk;
      const events = text
          .split('\n')
          .filter(line => line.startsWith('{'))
          .map(line => JSON.parse(line)),
        stopped = events.filter(event => event.worker === pod && event.type === 'aborted');
      assert.ok(stopped.length >= 1, 'the worker that was cut off stopped a run');
      for (const { runId, reason, at } of stopped) {
        const taken = events.find(event => event.worker !== pod && event.type === 'recovered' && event.runId === runId);
        assert.ok(reason === 'Lease lost' && taken && at < taken.at, `${pod} stopped ${runId} (${reason}) before another worker took it over`);
        console.log(`${pod} stopped ${runId} by its own clock ${taken.at - at} ms before another worker took it over.`);
      }
    } else if (command === 'resumed') {
      // Succeeds once the worker has caused an external effect of a run after the given number.
      const { applications } = await (await fetch(effects + '/stats')).json();
      if (!applications.some(effect => effect.by === process.argv[3] && Number(effect.runId.slice(4)) > Number(process.argv[4]))) process.exit(1);
    } else if (command === 'verify') {
      const total = Number(process.argv[3]),
        rows = await all(),
        { applications } = await (await fetch(effects + '/stats')).json();
      assert.equal(rows.length, total);
      assert.ok(
        rows.every(row => row.status === 'succeeded'),
        'every run succeeded'
      );
      assert.equal(applications.length, total * 3, 'no duplicated external effect');
      assert.equal(new Set(applications.map(effect => effect.runId + '/' + effect.actionId)).size, total * 3);
      assert.equal(new Set(applications.map(effect => effect.key)).size, total * 3);
      const recovered = rows.filter(row => row.attempts > 1).map(row => row.run_id);
      assert.ok(recovered.length >= 1, 'the crashed worker left a run that was recovered');
      const workers = [...new Set(applications.map(effect => effect.by))];
      const minimum = Number(process.argv[4] ?? 3);
      assert.ok(workers.length >= minimum, `effects came from at least ${minimum} worker pods: ` + workers.join(','));
      console.log(
        `Scheduled workers finished ${total} runs with ${applications.length} external effects, each once, across ${workers.length} worker pods; recovered after the crash: ${recovered.join(', ')}.`
      );
    } else throw Error('Unknown run supervisor command');
  } finally {
    await pool.end();
  }
}
