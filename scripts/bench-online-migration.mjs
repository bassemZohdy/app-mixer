#!/usr/bin/env node
// Migrates a large collection online while other processes write to it, and reports what the writers noticed.
// `node scripts/bench-online-migration.mjs [records=100000] [writers=4] [pauseMs=5] [secondsAround=2]` prints one JSON object.
//
// Each writer changes, creates and deletes records of its own, one after another, with a pause in between. It passes the schema version it
// expects, and when that is refused it reads the new version and repeats the write in the new shape. Every write that was acknowledged must
// be found after the migration, in the new shape; the script fails otherwise.
import { DatabaseSync } from 'node:sqlite';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { SqliteDataProvider } from '../packages/core/dist/index.js';

const scope = { tenantId: 'tenant', applicationId: 'app' },
  note = 'A few lines of text that the migration does not change. '.repeat(7),
  shapes = [(customer, total) => ({ customer, total, note }), (customer, total) => ({ customer: { name: customer }, total: { amount: total, currency: 'EUR' }, note })],
  convert = value => shapes[1](value.customer, value.total),
  // Spread over the key range, as random IDs are.
  recordId = n => 'order-' + String((n * 2654435761) % 4294967296).padStart(10, '0');

if (process.argv[2] === 'writer') {
  const [path, writer, writers, records, pauseMs] = process.argv.slice(3).map((value, i) => (i ? Number(value) : value)),
    provider = new SqliteDataProvider(path),
    attempts = [],
    last = {};
  let running = true,
    version = 0,
    random = writer + 1;
  const pick = below => (random = (random * 48271) % 2147483647) % below;
  process.on('message', () => (running = false));
  process.send('ready');
  for (let n = 1; running; n++) {
    const kind = pick(10),
      id = kind === 0 ? `new-${writer}-${n}` : recordId(writer + writers * pick(Math.floor(records / writers))),
      customer = `writer ${writer}, write ${n}`;
    for (let done = false; !done;) {
      const started = Date.now(),
        time = performance.now();
      let outcome = 'ok';
      try {
        const revision = provider.get(scope, 'orders', id, version)?.revision ?? null;
        if (kind === 1 && revision) provider.delete(scope, 'orders', id, revision, version);
        else provider.put(scope, 'orders', id, shapes[version](customer, n), revision, version);
        last[id] = kind === 1 && revision ? null : customer;
        done = true;
      } catch (error) {
        outcome = String(error.message);
        if (error.code === 'conflict') version = provider.getSchemaVersion(scope, 'orders');
      }
      attempts.push([started, performance.now() - time, outcome]);
    }
    await pause(pauseMs);
  }
  provider.close();
  process.send({ attempts, last }, () => process.disconnect());
} else {
  const [records, writers, pauseMs, around] = [100000, 4, 5, 2].map((value, i) => Number(process.argv[2 + i] ?? value));
  if (![records, writers].every(value => Number.isSafeInteger(value) && value > 0) || records < writers || !(pauseMs >= 0) || !(around >= 0)) {
    console.error('Usage: node scripts/bench-online-migration.mjs [records=100000] [writers=4] [pauseMs=5] [secondsAround=2]');
    process.exit(2);
  }
  const dir = mkdtempSync(join(tmpdir(), 'bench-online-migration-')),
    path = join(dir, 'data.sqlite'),
    provider = new SqliteDataProvider(path),
    children = [];
  try {
    // One transaction for all of them: `put` would wait for the disk once per record.
    const db = new DatabaseSync(path),
      insert = db.prepare('INSERT INTO business_records VALUES (?,?,?,?,1,?,0)');
    db.exec('BEGIN');
    for (let n = 0; n < records; n++) insert.run(scope.tenantId, scope.applicationId, 'orders', recordId(n), JSON.stringify(shapes[0]('customer ' + n, n)));
    db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    const megabytes = Math.round(statSync(path).size / 1e6);

    for (let n = 0; n < writers; n++)
      children.push(fork(fileURLToPath(import.meta.url), ['writer', path, n, writers, records, pauseMs].map(String), { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }));
    await Promise.all(children.map(child => once(child, 'message')));
    await pause(around * 1000);
    const started = Date.now(),
      result = await provider.migrateOnline(scope, 'orders', {
        fromVersion: 0,
        transform: convert,
        validate: value => typeof value.customer.name === 'string' && Number.isSafeInteger(value.total.amount),
        limits: { maxRecords: 1000000, maxBytes: 2 ** 31 - 1 },
        evidence: { principalId: 'bench', reference: 'bench-online-migration', observedAt: Date.now() }
      }),
      ended = Date.now();
    await pause(around * 1000);
    const reports = await Promise.all(
      children.map(async child => {
        child.send('stop');
        return (await once(child, 'message'))[0];
      })
    );

    // What is stored must be what was written at the start or acknowledged last, no more and no less.
    const expected = new Map(Array.from({ length: records }, (_, n) => [recordId(n), 'customer ' + n]));
    for (const { last } of reports)
      for (const [id, customer] of Object.entries(last)) {
        if (customer === null) expected.delete(id);
        else expected.set(id, customer);
      }
    let wrong = 0;
    for (let after; ;) {
      const page = provider.list(scope, 'orders', { limit: 100, expectedSchemaVersion: 1, ...(after && { after }) });
      for (const { id, value } of page.items) {
        if (value.customer?.name !== expected.get(id) || value.total?.currency !== 'EUR') wrong++;
        expected.delete(id);
      }
      if (!(after = page.nextAfter)) break;
    }
    const lost = expected.size;

    const attempts = reports.flatMap(report => report.attempts),
      within = (from, to) => attempts.filter(([at]) => at >= from && at < to),
      phase = (list, seconds) => {
        const times = list.map(([, ms]) => ms).sort((a, b) => a - b),
          at = part => Number((times[Math.min(times.length - 1, Math.floor(times.length * part))] ?? 0).toFixed(1));
        return { writesPerSecond: Math.round(list.filter(([, , outcome]) => outcome === 'ok').length / Math.max(seconds, 0.001)), p50Ms: at(0.5), p99Ms: at(0.99), longestMs: at(1) };
      },
      refused = {};
    for (const [, , outcome] of attempts) if (outcome !== 'ok') refused[outcome] = (refused[outcome] ?? 0) + 1;
    const failed = Object.values(refused).reduce((sum, n) => sum + n, 0);
    console.log(
      JSON.stringify(
        {
          records,
          megabytes,
          writers,
          pauseMs,
          migration: { seconds: (ended - started) / 1000, lockedMs: result.lockedMs, migrated: result.count, prepared: result.prepared, digest: result.digest },
          before: phase(within(0, started), around),
          during: phase(within(started, ended), (ended - started) / 1000),
          after: phase(within(ended, Infinity), around),
          acknowledged: attempts.length - failed,
          refused,
          errorRate: Number((failed / attempts.length).toFixed(6)),
          lostRecords: lost,
          wrongRecords: wrong
        },
        null,
        2
      )
    );
    if (lost || wrong) process.exitCode = 1;
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
