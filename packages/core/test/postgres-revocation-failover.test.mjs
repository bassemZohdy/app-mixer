// Failover drill for the shared token revocation store, the release-floor registry, the extension approval store and the capability and authentication-failure audit logs (P2-02, P3-01, P3-04). A PostgreSQL primary streams to a synchronous standby
// (synchronous_commit=remote_apply). A TCP proxy stands in for the virtual address or service a platform repoints at a new
// primary. The drill revokes a token, kills the primary, checks that revocation lookups deny rather than allow while the
// database is down, promotes the standby, repoints the proxy and checks that the acknowledged revocation survived, that other
// tokens work again and that new revocations are accepted. Opt-in: APP_MIXER_TEST_POSTGRES_FAILOVER=docker (two PostgreSQL containers) or
// patroni (a cluster that promotes a standby by itself).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgresJwtRevocations, PostgresPublicationReleaseRegistry, PostgresExtensionApprovals, PostgresCapabilityAudit, PostgresAuthenticationFailureAudit } from '../dist/index.js';
import { failoverTests, startCluster, waitFor } from './fixtures/postgres-cluster.mjs';

const issuer = 'https://identity.example.test/',
  claims = jti => ({ iss: issuer, jti }),
  release = { tenantId: 'tenant', applicationId: 'app', environment: 'prod' },
  digestOf = version => String(version).padStart(64, '0');
const approvalScope = { tenantId: 'tenant', applicationId: 'demo' },
  admin = { tenantId: 'tenant', principalId: 'admin' },
  reference = { id: 'example.report', version: '1.0.0', scope: 'application' },
  operationOf = name => ({ extensionId: 'example.report', kind: 'tool', name });

test(
  'acknowledged revocations, release floors, extension approvals and audit logs survive a primary failover and lookups deny while the database is down',
  { skip: !failoverTests && 'set APP_MIXER_TEST_POSTGRES_FAILOVER=docker or patroni to run', timeout: 300000 },
  async t => {
    const cluster = await startCluster();
    let pool;
    try {
      pool = new pg.Pool({ connectionString: cluster.url, max: 2, connectionTimeoutMillis: 2000, idleTimeoutMillis: 1000 });
      pool.on('error', () => {});
      let now = 1700000000000;
      const store = new PostgresJwtRevocations({ issuer, clock: () => now, query: (sql, args) => pool.query(sql, args) });
      await store.initialize();
      const approvals = new PostgresExtensionApprovals({ query: (sql, args) => pool.query(sql, args), clock: () => now, authorize: () => true });
      await approvals.initialize();
      const audit = new PostgresCapabilityAudit({ clock: () => now, query: (sql, args) => pool.query(sql, args) });
      await audit.initialize();
      const auditEvent = n => ({ invocationId: 'invocation-' + n, operationId: 'write', tenantId: 'tenant', principalId: 'user', outcome: 'attempt' });
      for (const n of [1, 2, 3]) await audit.record(auditEvent(n));
      assert.deepEqual(
        (await audit.list('tenant')).map(row => row.sequence),
        [1, 2, 3]
      );
      const failures = new PostgresAuthenticationFailureAudit({ clock: () => now, query: (sql, args) => pool.query(sql, args) });
      await failures.initialize();
      for (const n of [1, 2]) await failures.record({ reason: 'unauthenticated', remoteAddress: '192.0.2.' + n });
      assert.deepEqual(
        (await failures.list()).map(row => row.sequence),
        [1, 2]
      );
      const kept = operationOf('kept'),
        withdrawn = operationOf('withdrawn');
      await approvals.decide(admin, approvalScope, reference, kept, { allowed: true, expiresAt: now + 3600000, expectedRevision: 0 });
      await approvals.decide(admin, approvalScope, reference, withdrawn, { allowed: true, expiresAt: now + 3600000, expectedRevision: 0 });
      await approvals.decide(admin, approvalScope, reference, withdrawn, { allowed: false, expiresAt: 0, expectedRevision: 1 });
      assert.equal(await approvals.isAllowed(admin, approvalScope, reference, kept), true);
      assert.equal(await approvals.isAllowed(admin, approvalScope, reference, withdrawn), false);
      const releases = new PostgresPublicationReleaseRegistry({ query: (sql, args) => pool.query(sql, args) });
      await releases.initialize();
      for (const version of [1, 2, 3]) await releases.register(release, version, digestOf(version));
      await releases.advanceFloor(release, 3);
      assert.equal(await releases.isAllowed(release, 2, digestOf(2)), false);
      assert.equal(await releases.isAllowed(release, 3, digestOf(3)), true);
      await store.revoke('revoked-before-failover', now + 3600000);
      assert.equal(await store.isTokenActive(claims('revoked-before-failover')), false);
      assert.equal(await store.isTokenActive(claims('other-token')), true);

      await cluster.killPrimary();
      const killed = performance.now();
      const outage = await store.isTokenActive(claims('other-token')).then(
        value => ({ value }),
        error => ({ error })
      );
      assert.ok(outage.error || outage.value === false, 'a lookup during the outage must not allow the token');
      assert.ok(outage.error, 'the outage surfaces as a database error, which the authenticator turns into a denial');
      await assert.rejects(store.revoke('during-outage', now + 3600000));
      await assert.rejects(releases.isAllowed(release, 3, digestOf(3)), 'a release check during the outage must fail, not allow');
      await assert.rejects(failures.record({ reason: 'unauthenticated', remoteAddress: '192.0.2.99' }), 'an authentication-failure audit write during the outage must fail');
      await assert.rejects(audit.record(auditEvent(99)), 'an audit write during the outage must fail so that the audited operation does not run');
      const approvalOutage = await approvals.isAllowed(admin, approvalScope, reference, kept).then(
        value => ({ value }),
        error => ({ error })
      );
      assert.ok(approvalOutage.error || approvalOutage.value === false, 'an approval check during the outage must not allow');

      await cluster.promote();
      const recovered = await waitFor(
        'lookups to recover',
        async () => {
          try {
            return await store.isTokenActive(claims('other-token'));
          } catch {
            return false;
          }
        },
        40
      );
      t.diagnostic(`revocation lookups allowed an unrevoked token again ${((performance.now() - killed) / 1000).toFixed(1)} s after the primary was killed`);
      assert.equal(recovered, true);
      assert.equal(await store.isTokenActive(claims('revoked-before-failover')), false, 'an acknowledged revocation is not lost by the failover');
      await store.revoke('revoked-after-failover', now + 3600000);
      assert.equal(await store.isTokenActive(claims('revoked-after-failover')), false);
      assert.equal(await store.isTokenActive(claims('other-token')), true);
      assert.equal(await releases.isAllowed(release, 2, digestOf(2)), false, 'the release floor is not lowered by the failover');
      assert.equal(await releases.isAllowed(release, 3, digestOf(3)), true);
      assert.deepEqual(
        (await audit.list('tenant')).map(row => row.invocationId),
        ['invocation-1', 'invocation-2', 'invocation-3'],
        'acknowledged audit events survive the failover'
      );
      assert.deepEqual(
        (await failures.list()).map(row => row.sequence),
        [1, 2],
        'acknowledged authentication failures survive the failover'
      );
      await failures.record({ reason: 'unauthenticated', remoteAddress: '192.0.2.3' });
      assert.deepEqual(
        (await failures.list()).map(row => row.sequence),
        [1, 2, 3]
      );
      await audit.record(auditEvent(4));
      assert.deepEqual(
        (await audit.list('tenant')).map(row => row.sequence),
        [1, 2, 3, 4],
        'sequence numbers continue without a gap or a duplicate'
      );
      assert.equal(await approvals.isAllowed(admin, approvalScope, reference, kept), true, 'an approval granted before the failover still holds');
      assert.equal(await approvals.isAllowed(admin, approvalScope, reference, withdrawn), false, 'a revoked approval is not resurrected by the failover');
      assert.equal((await approvals.history(admin, approvalScope, reference, withdrawn)).items.length, 2, 'the approval audit history survives');
      await approvals.decide(admin, approvalScope, reference, kept, { allowed: false, expiresAt: 0, expectedRevision: 1 });
      assert.equal(await approvals.isAllowed(admin, approvalScope, reference, kept), false);
      await releases.register(release, 4, digestOf(4));
      assert.equal(await releases.advanceFloor(release, 4), 4);
      assert.equal(await releases.isAllowed(release, 3, digestOf(3)), false);
    } finally {
      await pool?.end().catch(() => {});
      await cluster.cleanup();
    }
  }
);
