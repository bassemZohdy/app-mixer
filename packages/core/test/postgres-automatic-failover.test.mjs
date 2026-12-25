// A PostgreSQL cluster that fails over on its own (Patroni, etcd and HAProxy, see fixtures/postgres-cluster.mjs) while tokens are checked and
// revoked through the address that applications use. First the primary is cut off from the other nodes although applications still reach it,
// which is how two primaries could come about; later the new primary is killed. No acknowledged revocation may be lost or forgotten for a
// moment, and no two nodes may be primary at the same time. The drill also reports how long checks and revocations were impossible.
// Opt-in: APP_MIXER_TEST_POSTGRES_FAILOVER=patroni (Docker, about two minutes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { PostgresJwtRevocations } from '../dist/index.js';
import { startCluster, waitFor } from './fixtures/postgres-cluster.mjs';

const enabled = process.env.APP_MIXER_TEST_POSTGRES_FAILOVER === 'patroni',
  issuer = 'https://identity.example.test/',
  now = 1700000000000;

/** Repeats an operation until it is stopped, and keeps when every attempt started and ended and what came of it. */
function observe(operation, pauseMs) {
  const attempts = [];
  let running = true;
  const finished = (async () => {
    while (running) {
      const started = Date.now(),
        outcome = await operation().then(
          value => ({ value }),
          error => ({ error })
        );
      attempts.push({ started, ended: Date.now(), ...outcome });
      await delay(pauseMs);
    }
  })();
  return {
    attempts,
    succeeded: () => attempts.filter(({ error }) => !error),
    stop: () => {
      running = false;
      return finished;
    }
  };
}
/** The longest time between two successes in a row, in seconds. */
const longestGap = successes => Math.max(...successes.slice(1).map((attempt, i) => attempt.ended - successes[i].ended)) / 1000;
/** Asks a node itself, past the address for applications, whether it is a primary. */
async function isPrimary(node) {
  const client = new pg.Client({ connectionString: node.url, connectionTimeoutMillis: 1000, query_timeout: 1000 });
  client.on('error', () => {});
  await client.connect();
  try {
    return !(await client.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby;
  } finally {
    await client.end().catch(() => {});
  }
}

test(
  'a cluster that fails over on its own never has two primaries and keeps every acknowledged revocation',
  { skip: !enabled && 'set APP_MIXER_TEST_POSTGRES_FAILOVER=patroni to run', timeout: 600000 },
  async t => {
    const cluster = await startCluster();
    // The limits of the Data Plane. A server that stops waiting for its standby reports success with a warning, so the test also shows
    // that this statement timeout cannot turn a revocation that no standby has into an acknowledged one.
    const pool = new pg.Pool({ connectionString: cluster.url, max: 4, connectionTimeoutMillis: 2000, idleTimeoutMillis: 5000, query_timeout: 2000, statement_timeout: 1500 });
    pool.on('error', () => {});
    const store = new PostgresJwtRevocations({ issuer, clock: () => now, query: (sql, args) => pool.query(sql, args) }),
      isActive = jti => store.isTokenActive({ iss: issuer, jti }),
      acknowledged = [],
      forgotten = [];
    let observers = [];
    try {
      await store.initialize();
      await store.revoke('revoked-at-first', now + 3600000);
      for (const failure of ['cut off', 'killed']) {
        const checks = observe(async () => {
            if (await isActive('revoked-at-first')) forgotten.push('revoked-at-first');
            assert.equal(await isActive('never-revoked'), true);
          }, 100),
          revocations = observe(async () => {
            const jti = `${failure}-${Date.now()}`;
            await store.revoke(jti, now + 3600000);
            acknowledged.push(jti);
            if (await isActive(jti).catch(() => false)) forgotten.push(jti);
          }, 200),
          roles = new Map(cluster.nodes.map(node => [node.name, observe(() => isPrimary(node), 200)]));
        observers = [checks, revocations, ...roles.values()];
        await waitFor('some checks and revocations', () => checks.succeeded().length > 20 && revocations.succeeded().length > 5);

        const old = await cluster.primary();
        if (failure === 'cut off') await cluster.isolatePrimary();
        else await cluster.killPrimary();
        const failed = Date.now(),
          primaryAnswers = name =>
            roles
              .get(name)
              .succeeded()
              .filter(({ value }) => value);
        const next = await waitFor(
          'another primary, and a check and a revocation there',
          () => {
            const name = [...roles.keys()].find(name => name !== old && primaryAnswers(name).length),
              since = name && primaryAnswers(name)[0].ended;
            return name && [checks, revocations].every(({ succeeded }) => succeeded().at(-1).started > since) && name;
          },
          300
        );
        await Promise.all(observers.map(({ stop }) => stop()));

        const last = primaryAnswers(old).at(-1),
          first = primaryAnswers(next)[0],
          after = at => ((at - failed) / 1000).toFixed(1) + ' s';
        t.diagnostic(
          `${failure}: the old primary last answered as one after ${after(last.ended)}, the new one first after ${after(first.started)}; no check for ` +
            `${longestGap(checks.succeeded()).toFixed(1)} s, no revocation for ${longestGap(revocations.succeeded()).toFixed(1)} s`
        );
        assert.ok(last.ended < first.started, 'two nodes were primary at the same time');
        const between = revocations.attempts.filter(({ started, ended }) => started > failed && ended < first.started);
        assert.ok(between.length > 0 && between.every(({ error }) => error), 'a revocation was acknowledged by a primary without a standby');
        assert.ok(longestGap(checks.succeeded()) < 90 && longestGap(revocations.succeeded()) < 90, 'the cluster took too long');

        // The old primary comes back as a standby, and gives up what it could not pass on to another node.
        await (failure === 'cut off' ? cluster.reconnect(old) : cluster.restart(old));
        await cluster.whole();
        assert.equal(await cluster.primary(), next);
        assert.deepEqual(forgotten, [], 'a check that started after the revocation was acknowledged allowed the token');
        for (const jti of ['revoked-at-first', ...acknowledged]) assert.equal(await isActive(jti), false, jti);
        assert.equal(await isActive('never-revoked'), true);
      }
    } finally {
      await Promise.all(observers.map(({ stop }) => stop()));
      await pool.end().catch(() => {});
      await cluster.cleanup();
    }
  }
);
