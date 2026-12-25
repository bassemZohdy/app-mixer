// An online migration prepares the new values in a temporary table while others keep writing, then switches all records at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SqliteDataProvider } from '../dist/index.js';

const scope = { tenantId: 'tenant', applicationId: 'app' },
  forward = { fromVersion: 0, transform: value => ({ fullName: value.name }), validate: value => typeof value.fullName === 'string' },
  back = { fromVersion: 1, targetVersion: 0, transform: value => ({ name: value.fullName }), validate: value => typeof value.name === 'string' },
  evidence = { principalId: 'operator', reference: 'case 7', observedAt: 123 },
  id = n => 'person-' + String(n).padStart(4, '0');

/** A file with `count` people, and a second connection that stands for another process. */
function setup(t, count = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'app-mixer-online-')),
    path = join(dir, 'data.sqlite'),
    provider = new SqliteDataProvider(path),
    other = new SqliteDataProvider(path);
  t.after(() => {
    provider.close();
    other.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (let n = 0; n < count; n++) provider.put(scope, 'people', id(n), { name: 'Person ' + n }, null);
  return { dir, path, provider, other };
}
const everyone = provider => {
  const people = new Map();
  for (let after; ;) {
    const page = provider.list(scope, 'people', { limit: 100, ...(after && { after }) });
    for (const { id, revision, value } of page.items) people.set(id, { revision, value });
    if (!(after = page.nextAfter)) return people;
  }
};

test('FEAT-055 an online migration includes what others write, add and delete while it prepares', async t => {
  const { provider, other } = setup(t, 1000);
  provider.put({ ...scope, tenantId: 'other' }, 'people', id(1), { name: 'Of another tenant' }, null);
  let calls = 0;
  const transform = value => {
    // While the 500th record is converted, others write to records that were already prepared and to one that was not.
    if (++calls === 500) {
      other.delete(scope, 'people', id(40), 1);
      other.compactTombstones(scope, 'people', { limit: 10 });
      other.put(scope, 'people', id(40), { name: 'Same ID and revision' }, null);
      other.put(scope, 'people', id(10), { name: 'Renamed' }, 1);
      other.delete(scope, 'people', id(20), 1);
      other.put(scope, 'people', id(900), { name: 'Renamed later' }, 1);
      other.put(scope, 'people', 'a-new-person', { name: 'New' }, null);
      other.delete(scope, 'people', id(30), 1);
      other.put(scope, 'people', id(30), { name: 'Back again' }, null);
    }
    // The second pass has read its records already, so only the switch can notice this one.
    if (calls === 1001) other.put(scope, 'people', id(5), { name: 'At the last moment' }, 1);
    return forward.transform(value);
  };
  const result = await provider.migrateOnline(scope, 'people', { ...forward, transform, evidence });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.count, 1000);
  assert.equal(result.prepared, 1005, 'prepared after the first pass: the renamed, the new, the restored, the replaced and the last one');
  assert.equal(calls, 1005);

  const people = everyone(other);
  assert.equal(people.size, 1000);
  assert.ok([...people.values()].every(({ value }) => Object.keys(value).join() === 'fullName'));
  assert.deepEqual(people.get(id(0)), { revision: 2, value: { fullName: 'Person 0' } });
  assert.deepEqual(people.get(id(5)), { revision: 3, value: { fullName: 'At the last moment' } });
  assert.deepEqual(people.get(id(10)), { revision: 3, value: { fullName: 'Renamed' } });
  assert.deepEqual(people.get(id(900)), { revision: 3, value: { fullName: 'Renamed later' } });
  assert.deepEqual(people.get('a-new-person'), { revision: 2, value: { fullName: 'New' } });
  assert.deepEqual(people.get(id(30)), { revision: 4, value: { fullName: 'Back again' } });
  assert.deepEqual(people.get(id(40)), { revision: 2, value: { fullName: 'Same ID and revision' } });
  assert.equal(people.has(id(20)), false);
  assert.equal(provider.get({ ...scope, tenantId: 'other' }, 'people', id(1)).value.name, 'Of another tenant');

  // The history, the audit and the fences are those of a migration in one transaction.
  const [event] = provider.migrationAudit(scope, 'people').items;
  assert.deepEqual([event.fromVersion, event.toVersion, event.targetVersion, event.recordCount, event.digest, event.reference], [0, 1, null, 1000, result.digest, 'case 7']);
  assert.throws(() => other.put(scope, 'people', id(0), { name: 'Old shape' }, 2), /schema version conflict/);
  assert.throws(() => other.put(scope, 'people', id(0), { fullName: 'Old revision' }, 1, 1), /revision conflict/);
  assert.equal(other.put(scope, 'people', id(20), { fullName: 'Recreated' }, null, 1).revision, 3, 'the deleted record kept its revision counter');
});

test('FEAT-055 an online migration can be undone online, and can be rehearsed', async t => {
  const { provider } = setup(t, 445);
  // Together more than one batch may hold, in several scripts, with IDs that JSON has to escape.
  for (const name of ['é'.repeat(300000), '日本語'.repeat(70000), '😀"\\ \u2028', 'x'.repeat(600000)]) provider.put(scope, 'people', `person-"${name.slice(0, 2)}"`, { name }, null);
  provider.put(scope, 'people', 'person-é\\', { name: '' }, null);
  const before = everyone(provider),
    preview = provider.previewMigration(scope, 'people'),
    bytes = [...before.values()].reduce((sum, { value }) => sum + Buffer.byteLength(JSON.stringify(value) + JSON.stringify(forward.transform(value))), 0);
  let turns = 0,
    counting = true;
  const count = () => {
    turns++;
    if (counting) setImmediate(count);
  };
  setImmediate(count);
  const rehearsal = await provider.migrateOnline(scope, 'people', { ...forward, rehearse: true, limits: { maxRecords: 450, maxBytes: bytes } });
  counting = false;
  assert.ok(turns >= 5, `the host's other work got ${turns} turns meanwhile`);
  assert.deepEqual(rehearsal, { ...preview, prepared: 450, lockedMs: 0 }, 'with the digest of previewMigration, and at exactly the limits');
  assert.deepEqual(everyone(provider), before);
  assert.equal(provider.getSchemaVersion(scope, 'people'), 0);

  // Two collections at the same time on one connection.
  provider.put(scope, 'animals', 'cat', { name: 'Tom' }, null);
  const [result] = await Promise.all([provider.migrateOnline(scope, 'people', forward), provider.migrateOnline(scope, 'animals', forward)]);
  assert.deepEqual(provider.get(scope, 'animals', 'cat', 1).value, { fullName: 'Tom' });
  assert.deepEqual(
    [...everyone(provider)],
    [...before].map(([id, { value }]) => [id, { revision: 2, value: { fullName: value.name } }])
  );
  assert.equal(result.digest, preview.digest, 'the digest names the records before the migration');
  assert.deepEqual(provider.migrationAudit(scope, 'people').items, [], 'without evidence there is no audit event');
  await assert.rejects(provider.migrateOnline(scope, 'people', { ...back, targetVersion: 1 }), /Invalid data migration/);
  provider.put(scope, 'people', id(3), { fullName: 'Written in the new shape' }, 2, 1);
  const undone = await provider.migrateOnline(scope, 'people', { ...back, evidence });
  assert.equal(undone.schemaVersion, 2);
  assert.notEqual(undone.digest, result.digest);
  assert.deepEqual(provider.get(scope, 'people', id(3)), { id: id(3), revision: 4, value: { name: 'Written in the new shape' } });
  assert.deepEqual(provider.rollbackHistory(scope, 'people').items, [{ fromVersion: 1, toVersion: 2, targetVersion: 0, digest: undone.digest, recordCount: 450 }]);
  assert.equal(provider.migrationAudit(scope, 'people').items[0].targetVersion, 0);
  await assert.rejects(provider.migrateOnline(scope, 'people', { ...forward, fromVersion: 5, targetVersion: 4 }), /conflict/);
});

test('FEAT-055 an online migration that fails, is stopped or comes second changes nothing', async t => {
  const { provider, other } = setup(t, 450),
    before = everyone(provider),
    bytes = [...before.values()].reduce((sum, { value }) => sum + Buffer.byteLength(JSON.stringify(value) + JSON.stringify(forward.transform(value))), 0),
    unchanged = version => {
      assert.equal(provider.getSchemaVersion(scope, 'people'), version);
      const names = provider.db.prepare("SELECT name FROM temp.sqlite_master WHERE type='table'").all();
      assert.deepEqual(names, [], 'no temporary table is left');
    },
    nth = (n, action) => {
      let calls = 0;
      return value => (++calls === n ? action() : forward.transform(value));
    };
  const abort = new AbortController(),
    fail = message => () => {
      throw Error(message);
    };
  for (const [plan, problem] of [
    [{ transform: nth(400, fail('cannot convert')) }, /cannot convert/],
    [{ transform: nth(400, () => ({ fullName: 5 })) }, /Migration validation failed/],
    [{ transform: nth(400, async () => ({ fullName: 'late' })) }, /Invalid data value/],
    [{ validate: async () => true }, /Migration validation failed/],
    [{ limits: { maxRecords: 449 } }, /too large/],
    [{ limits: { maxBytes: 5000 } }, /too large/],
    [{ limits: { maxBytes: bytes - 1 } }, /too large/],
    [{ transform: nth(300, () => (abort.abort(Error('stopped')), { fullName: 'x' })), signal: abort.signal }, /stopped/],
    [{ signal: AbortSignal.abort(Error('stopped before')) }, /stopped before/]
  ]) {
    await assert.rejects(provider.migrateOnline(scope, 'people', { ...forward, ...plan }), problem);
    unchanged(0);
  }
  assert.deepEqual(everyone(provider), before);

  // Direct access has damaged a record.
  for (const revision of [0, Number.MAX_SAFE_INTEGER]) {
    provider.db.prepare('UPDATE business_records SET revision=? WHERE record_id=?').run(revision, id(449));
    await assert.rejects(provider.migrateOnline(scope, 'people', forward), /Invalid migration record/);
    unchanged(0);
  }
  provider.db.prepare('UPDATE business_records SET revision=1 WHERE record_id=?').run(id(449));

  // Another process migrates the collection first, by its own transaction, while this one prepares.
  const first = () => {
    other.migrateCollection(scope, 'people', { ...forward, toVersion: 1, digest: other.previewMigration(scope, 'people').digest });
    return { fullName: 'x' };
  };
  await assert.rejects(provider.migrateOnline(scope, 'people', { ...forward, transform: nth(300, first) }), /conflict/);
  unchanged(1);
  assert.deepEqual(provider.get(scope, 'people', id(299)), { id: id(299), revision: 2, value: { fullName: 'Person 299' } });
  await assert.rejects(provider.migrateOnline(scope, 'people', forward), /conflict/);
});

test('FEAT-055 an online migration checks its plan', async t => {
  const { provider } = setup(t);
  for (const bad of [
    undefined,
    {},
    { ...forward, fromVersion: -1 },
    { ...forward, fromVersion: 0.5 },
    { ...forward, fromVersion: Number.MAX_SAFE_INTEGER },
    { ...forward, transform: undefined },
    { ...forward, validate: 'yes' },
    { ...forward, targetVersion: 0 },
    { ...back, targetVersion: -1 },
    { ...forward, limits: { maxRecords: 0 } },
    { ...forward, limits: { maxRecords: 1000001 } },
    { ...forward, limits: { maxBytes: 0 } },
    { ...forward, limits: { maxBytes: 2 ** 31 } },
    { ...forward, limits: 5 }
  ])
    await assert.rejects(provider.migrateOnline(scope, 'people', bad), /Invalid data migration/);
  for (const bad of [{}, { ...evidence, reference: '' }, { ...evidence, extra: 1 }])
    await assert.rejects(provider.migrateOnline(scope, 'people', { ...forward, evidence: bad }), /Invalid migration evidence/);
  await assert.rejects(provider.migrateOnline({ ...scope, tenantId: '' }, 'people', forward), /Invalid data key/);
  for (const [maxRecords, maxBytes] of [
    [1, 1],
    [1000000, 2 ** 31 - 1]
  ])
    assert.equal((await provider.migrateOnline(scope, 'people', { ...forward, rehearse: true, limits: { maxRecords, maxBytes } })).count, 0);
  assert.deepEqual(await provider.migrateOnline(scope, 'people', forward).then(({ schemaVersion, count }) => [schemaVersion, count]), [1, 0], 'an empty collection has a version too');
});

test('FEAT-055 an online migration ends although others never stop writing', async t => {
  const { provider, other } = setup(t, 150);
  let calls = 0;
  const transform = (value, key) => {
    // Every record changes while it is prepared, in all ten passes. The switch then has to prepare all of them, and nobody else can write.
    if (++calls <= 1500) other.put(scope, 'people', key, { name: 'Write ' + calls }, Math.ceil(calls / 150));
    return forward.transform(value);
  };
  const result = await provider.migrateOnline(scope, 'people', { ...forward, transform });
  assert.deepEqual([result.count, result.prepared, calls], [150, 1650, 1650]);
  assert.deepEqual(provider.get(scope, 'people', id(149)), { id: id(149), revision: 12, value: { fullName: 'Write 1500' } });
});

test('FEAT-055 writers in other processes lose nothing during an online migration, and each is refused once', { timeout: 60000 }, () => {
  const script = fileURLToPath(new URL('../../../scripts/bench-online-migration.mjs', import.meta.url)),
    run = spawnSync(process.execPath, ['--no-warnings', script, '3000', '3', '1', '0.3'], { encoding: 'utf8', timeout: 50000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(report.refused, { 'Data schema version conflict': 3 });
  assert.deepEqual([report.lostRecords, report.wrongRecords], [0, 0]);
  assert.ok(report.before.writesPerSecond > 0 && report.after.writesPerSecond > 0, run.stdout);
  assert.ok(report.migration.prepared >= report.migration.migrated, run.stdout);
});

for (const phase of ['prepare', 'switch'])
  test(`FEAT-055 an online migration that is killed in its ${phase} leaves the collection as it was`, { timeout: 30000 }, async t => {
    const { dir, path, provider } = setup(t, 450),
      before = everyone(provider),
      barrier = join(dir, 'barrier'),
      child = fork(fileURLToPath(new URL('./fixtures/online-migration-crash.mjs', import.meta.url)), [path, barrier, phase], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }),
      exited = once(child, 'exit');
    t.after(() => child.kill('SIGKILL'));
    for (let i = 0; !existsSync(barrier); i++) {
      assert.ok(i < 750 && child.exitCode === null, 'the migration reaches its barrier');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(readFileSync(barrier, 'utf8'), phase);
    child.kill('SIGKILL');
    await exited;
    const db = new DatabaseSync(path);
    db.exec('DROP TRIGGER IF EXISTS test_migration_crash');
    db.close();
    assert.equal(provider.getSchemaVersion(scope, 'people'), 0);
    assert.deepEqual(everyone(provider), before);
    assert.deepEqual(provider.migrationAudit(scope, 'people').items, []);
    assert.equal((await provider.migrateOnline(scope, 'people', { ...forward, evidence })).count, 450);
  });
