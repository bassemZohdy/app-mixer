// Runs on a shared PostgreSQL registry whose actions take effect at a real external provider, GitHub's REST API. One worker is killed
// after GitHub applied its action and before the answer arrived, another before its request left the machine. The surviving workers ask
// GitHub what happened and finish every run, with each effect applied once. Opt-in: APP_MIXER_TEST_GITHUB=1 with GITHUB_REPOSITORY, a
// GITHUB_TOKEN that has `issues: write`, and APP_MIXER_TEST_POSTGRES_URL. The diagnostics are the transcript.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PostgresAgentRuns, checkIdempotencyContract } from '../dist/index.js';
import { waitFor } from '../../../scripts/wait-for.mjs';
import { githubProvider, listedMs, losingRelay, settleMs, sleep } from '../../core/test/fixtures/github-provider.mjs';

const url = process.env.APP_MIXER_TEST_POSTGRES_URL,
  github = process.env.APP_MIXER_TEST_GITHUB === '1',
  nodePath = fileURLToPath(new URL('./fixtures/run-node.mjs', import.meta.url)),
  scope = { tenantId: 'tenant', agentId: 'agent' };
const log = (t, text) => t.diagnostic(`${new Date().toISOString()} ${text}`),
  until = (message, timeoutMs, condition) => waitFor(condition, { message, timeoutMs, intervalMs: 500 });

test(
  'runs of killed workers finish against the GitHub API without a duplicate effect',
  { skip: !(github && url) && 'set APP_MIXER_TEST_GITHUB=1, GITHUB_REPOSITORY, GITHUB_TOKEN and APP_MIXER_TEST_POSTGRES_URL to run against the GitHub API', timeout: 300000 },
  async t => {
    const schema = 'run_github_' + randomUUID().replaceAll('-', ''),
      pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    const transaction = async operation => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await operation((sql, args) => client.query(sql, args));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    };
    const provider = githubProvider(),
      relays = { 'node-a': await losingRelay(provider.host, provider.port), 'node-b': await losingRelay(provider.host, provider.port) },
      nodes = new Map(),
      events = [];
    relays['node-a'].state.mode = 'lose-response';
    relays['node-b'].state.mode = 'lose-request';
    const start = async (nodeId, concurrency) => {
      const child = fork(nodePath, [url, schema, nodeId, `github:${relays[nodeId]?.port ?? 0}:${provider.batch}`, concurrency], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      nodes.set(nodeId, child);
      child.on('message', message => events.push({ nodeId, ...message }));
      await until(nodeId + ' to start', 20000, () => events.some(event => event.nodeId === nodeId && event.type === 'ready'));
    };
    const end = async (nodeId, stop) => {
      const child = nodes.get(nodeId),
        gone = once(child, 'exit');
      stop(child);
      return (await gone)[0];
    };
    try {
      await pool.query(`CREATE SCHEMA "${schema}"`);
      await provider.cleanup();
      const runs = new PostgresAgentRuns({ enabled: true, query: (sql, args) => pool.query(sql, args), transaction });
      await runs.initialize();
      const ids = ['run-1', 'run-2', 'run-3'];
      for (const runId of ids) await runs.create(scope, runId, { definitionVersion: 1, maxAttempts: 3, deadline: Date.now() + 600000 });

      // GitHub applies node-a's first action and the answer is lost; node-b's first request never reaches GitHub. Both workers wait, renewing
      // their leases, until they are killed.
      await Promise.all([start('node-a', '1'), start('node-b', '1')]);
      await until('GitHub to apply the first action of node-a', 30000, async () => (await provider.orders()).length === 1);
      await until('node-b to send its first action', 30000, () => relays['node-b'].state.kept === 1);
      const [applied, lost] = ['node-a', 'node-b'].map(nodeId => events.find(event => event.nodeId === nodeId && event.type === 'claimed').runId);
      for (const nodeId of ['node-a', 'node-b']) await end(nodeId, child => child.kill('SIGKILL'));
      log(t, `node-a was killed mid-request: GitHub had applied ${applied}/a1 and the answer never arrived`);
      log(t, `node-b was killed mid-request: ${lost}/a1 never reached GitHub`);

      const survivors = ['node-c', 'node-d'];
      await Promise.all(survivors.map(nodeId => start(nodeId, '4')));
      await until('every run to succeed', 120000, async () => (await Promise.all(ids.map(runId => runs.get(scope, runId)))).every(run => run.status === 'succeeded'));
      for (const nodeId of survivors) assert.equal(await end(nodeId, child => child.send('stop')), 0, nodeId + ' stopped cleanly');

      assert.deepEqual(
        events.filter(event => event.type === 'error'),
        []
      );
      const reconciled = events.filter(event => event.type === 'reconciled' && event.outcome !== 'unknown').map(event => [event.runId, event.actionId, event.outcome]);
      assert.deepEqual(
        reconciled.sort(),
        [
          [applied, 'a1', 'applied'],
          [lost, 'a1', 'not_applied']
        ].sort()
      );
      assert.ok(
        events.some(event => event.type === 'reconciled' && event.runId === lost && event.outcome === 'unknown'),
        `the lost request was left undecided until ${settleMs} ms had passed`
      );
      for (const runId of ids) assert.equal((await runs.get(scope, runId)).attempts, runId === applied || runId === lost ? 2 : 1, runId + ' attempts');
      await sleep(listedMs);
      const orders = await provider.orders();
      assert.deepEqual(
        orders.map(order => order.runId + '/' + order.actionId).sort(),
        ids.flatMap(runId => ['a1', 'a2', 'a3'].map(actionId => runId + '/' + actionId)),
        'every action took effect once'
      );
      assert.equal(new Set(orders.map(order => order.key)).size, orders.length);
      log(t, `node-c and node-d reconciled ${reconciled.map(([runId, actionId, outcome]) => `${runId}/${actionId} as ${outcome}`).join(' and ')} and finished all ${ids.length} runs`);
      log(t, `GitHub holds ${orders.length} labels for ${ids.length * 3} actions, one each`);
    } finally {
      for (const child of nodes.values()) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      for (const relay of Object.values(relays)) await relay.close();
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
      await pool.end();
      await provider.cleanup();
    }
  }
);

test(
  'the GitHub API passes the idempotency contract when the label is named after the key, and fails it otherwise',
  { skip: !github && 'set APP_MIXER_TEST_GITHUB=1, GITHUB_REPOSITORY and GITHUB_TOKEN to run against the GitHub API', timeout: 120000 },
  async t => {
    const provider = githubProvider(),
      contract = {
        async countEffects(key) {
          await sleep(listedMs);
          return (await provider.placed(key)).length;
        },
        input: { sku: 'C-1', quantity: 1 },
        conflictingInput: { sku: 'C-1', quantity: 7 },
        concurrency: 4
      };
    try {
      const named = await checkIdempotencyContract({ ...contract, dispatch: (input, key) => provider.placeOnce(key, input) });
      assert.deepEqual(named.findings, []);
      assert.equal(named.passed, true);
      const blind = await checkIdempotencyContract({ ...contract, dispatch: (input, key) => provider.place(key, input) });
      assert.equal(blind.passed, false, 'the check notices a provider call that ignores the key');
      log(t, `label named after the key: passed; label with a random name: ${blind.findings.map(finding => `${finding.check}: ${finding.problem}`).join('; ')}`);
    } finally {
      await provider.cleanup();
    }
  }
);
