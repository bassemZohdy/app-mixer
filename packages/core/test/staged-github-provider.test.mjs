// Staged submissions against a real external provider: GitHub's REST API, over the internet. Opt-in: APP_MIXER_TEST_GITHUB=1 with
// GITHUB_REPOSITORY and a GITHUB_TOKEN that has `issues: write`. A relay loses the answer or the request, and the client sees the same
// timeout in both cases. GitHub has no idempotency keys for this call, so a blind retry would place the order twice; the last step
// shows that it does. The diagnostics are the transcript.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { CapabilityRegistry, SqliteStagedOperations } from '../dist/index.js';
import { githubProvider, listedMs, losingRelay, settleMs, sleep } from './fixtures/github-provider.mjs';

const enabled = process.env.APP_MIXER_TEST_GITHUB === '1',
  scope = { tenantId: 'tenant', applicationId: 'app' },
  context = { tenantId: 'tenant', principalId: 'operator', origin: 'ui' },
  evidence = { principalId: 'operator', reference: 'labels-read-from-github' };

test(
  'staged submissions reconcile an ambiguous timeout against the GitHub API without a duplicate effect',
  { skip: !enabled && 'set APP_MIXER_TEST_GITHUB=1, GITHUB_REPOSITORY and GITHUB_TOKEN to run against the GitHub API', timeout: 300000 },
  async t => {
    const github = githubProvider(),
      relay = await losingRelay(github.host, github.port),
      staged = new SqliteStagedOperations(':memory:'),
      registry = new CapabilityRegistry(() => {}),
      attempts = [],
      gaveUpAt = new Map();
    const log = text => t.diagnostic(`${new Date().toISOString()} ${text}`);
    registry.register(
      { operationId: 'orders.place', method: 'POST', path: '/orders' },
      {
        authorize: () => true,
        validate: input => typeof input.idempotencyKey === 'string' && Number.isSafeInteger(input.payload.quantity),
        execute: async input => {
          attempts.push(input.idempotencyKey);
          return github.place(input.idempotencyKey, input.payload, { through: relay.port, timeoutMs: 4000 });
        }
      }
    );
    const attemptsFor = operation => attempts.filter(key => key === operation.idempotencyKey).length;
    // Asks GitHub itself. Applied needs exactly one label with the same order. Not applied needs no label, and more time since the client
    // gave up than GitHub allows a request to take.
    const verify = async (_scope, operation) => {
      const orders = await github.placed(operation.idempotencyKey);
      if (orders.length) return orders.length === 1 && isDeepStrictEqual(orders[0], operation.payload) ? 'applied' : 'unknown';
      return Date.now() - gaveUpAt.get(operation.id) >= settleMs ? 'not_applied' : 'unknown';
    };
    const submitAndLose = async (operation, mode) => {
      relay.state.mode = mode;
      await assert.rejects(staged.submit(scope, operation.id, registry, context), /timed out/);
      gaveUpAt.set(operation.id, Date.now());
      relay.state.mode = 'pass';
      assert.equal(staged.get(scope, operation.id).status, 'uncertain');
      await assert.rejects(staged.submit(scope, operation.id, registry, context), /not staged/, 'an uncertain submission is never retried on its own');
      log(`${operation.payload.sku}: the client timed out on attempt ${attemptsFor(operation)} (${mode}); the submission is uncertain`);
    };
    try {
      await github.cleanup();

      // 1. GitHub places the order and its answer is lost.
      const first = staged.stage(scope, 'orders.place', { sku: 'A-1', quantity: 2 }, 'order-1');
      await submitAndLose(first, 'lose-response');
      for (const end = Date.now() + settleMs; (await github.placed(first.idempotencyKey)).length === 0; await sleep(500)) assert.ok(Date.now() < end, 'GitHub placed the order');
      assert.equal(await staged.verifyAndReconcile(scope, first.id, verify, evidence), 'applied');
      assert.equal(staged.get(scope, first.id).status, 'succeeded');
      assert.equal(attemptsFor(first), 1);
      log('A-1: GitHub holds one label for the key; reconciled as applied');

      // 2. The request is lost. Nothing distinguishes this from the first case until GitHub has been asked, late enough.
      const second = staged.stage(scope, 'orders.place', { sku: 'B-2', quantity: 1 }, 'order-2');
      await submitAndLose(second, 'lose-request');
      assert.equal(await staged.verifyAndReconcile(scope, second.id, verify, evidence), 'unknown', 'too early to rule out a late effect');
      assert.equal(staged.get(scope, second.id).status, 'uncertain');
      log('B-2: GitHub holds no label yet, and it is too early to conclude anything; still uncertain');
      await sleep(settleMs);
      assert.equal(await staged.verifyAndReconcile(scope, second.id, verify, evidence), 'not_applied');
      assert.equal(staged.get(scope, second.id).status, 'staged');
      log(`B-2: GitHub holds no label ${settleMs / 1000} s after the timeout; reconciled as not applied`);

      // 3. The explicit resubmission loses its answer as well: two attempts, one order.
      await submitAndLose(second, 'lose-response');
      for (const end = Date.now() + settleMs; (await github.placed(second.idempotencyKey)).length === 0; await sleep(500)) assert.ok(Date.now() < end, 'GitHub placed the order');
      assert.equal(await staged.verifyAndReconcile(scope, second.id, verify, evidence), 'applied');
      assert.equal(staged.get(scope, second.id).status, 'succeeded');
      assert.equal(attemptsFor(second), 2);
      log('B-2: GitHub holds one label for the key after two attempts; reconciled as applied');

      // 4. An undisturbed submission, for comparison.
      const third = staged.stage(scope, 'orders.place', { sku: 'C-3', quantity: 5 }, 'order-3');
      assert.deepEqual(await staged.submit(scope, third.id, registry, context), { created: true });
      assert.equal(staged.get(scope, third.id).status, 'succeeded');

      await sleep(listedMs);
      const bySku = orders => orders.map(({ key, sku, quantity }) => ({ key, sku, quantity })).sort((a, b) => a.sku.localeCompare(b.sku));
      const expected = [first, second, third].map(operation => ({ key: operation.idempotencyKey, ...operation.payload }));
      assert.deepEqual(bySku(await github.orders()), expected, 'each order was placed exactly once');
      assert.deepEqual(
        [first, second].map(operation => staged.listReconciliationEvidence(scope, operation.id).map(record => record.outcome)),
        [['applied'], ['not_applied', 'applied']]
      );
      log('three orders, four attempts, three labels; every order placed exactly once');

      // GitHub does not deduplicate by the key, so the count above would have shown a blind retry.
      await github.place(third.idempotencyKey, third.payload);
      await sleep(listedMs);
      assert.equal((await github.placed(third.idempotencyKey)).length, 2);
      log('C-3: sending the same order again, without reconciling, places it a second time');
    } finally {
      staged.close();
      await relay.close();
      await github.cleanup();
    }
  }
);
