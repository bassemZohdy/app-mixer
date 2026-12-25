import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installSchema, openDatabase } from '../dist/index.js';
import { walCommits } from './fixtures/wal-commits.mjs';

const withFile = work => {
  const dir = mkdtempSync(join(tmpdir(), 'app-mixer-schema-')),
    open = [];
  try {
    work(join(dir, 'x.sqlite'), path => {
      const db = openDatabase(path);
      open.push(db);
      return db;
    });
  } finally {
    for (const db of open) db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
};
const names = db =>
  db
    .prepare('SELECT name FROM sqlite_master ORDER BY name')
    .all()
    .map(row => row.name);
const schema = db => () => {
  db.exec('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, value TEXT); CREATE INDEX IF NOT EXISTS items_value ON items(value);');
  if (
    !db
      .prepare('PRAGMA table_info(items)')
      .all()
      .some(column => column.name === 'added')
  )
    db.exec('ALTER TABLE items ADD COLUMN added TEXT');
  db.exec("CREATE TRIGGER IF NOT EXISTS items_kept BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT,'kept'); END;");
};

test('FIX-062 a schema is created in one commit, and an installed one is only read', () =>
  withFile((path, open) => {
    const db = open(path);
    installSchema(db, schema(db));
    assert.equal(walCommits(path), 1);
    assert.deepEqual(
      names(db).filter(name => name.startsWith('items')),
      ['items', 'items_kept', 'items_value']
    );
    installSchema(db, schema(db));
    assert.equal(walCommits(path), 1);
    db.exec("INSERT INTO items(id) VALUES ('writes work again')");
  }));

test('FIX-062 opening a file whose schema is installed does not wait for a writer', () =>
  withFile((path, open) => {
    const writer = open(path);
    installSchema(writer, schema(writer));
    writer.exec('BEGIN IMMEDIATE');
    const started = Date.now(),
      reader = open(path);
    installSchema(reader, schema(reader));
    assert.ok(Date.now() - started < 2000, 'returned before the busy timeout');
    writer.exec('ROLLBACK');
  }));

test('FIX-062 a missing piece of an older schema is added', () =>
  withFile((path, open) => {
    const db = open(path);
    installSchema(db, schema(db));
    db.exec('DROP TRIGGER items_kept');
    installSchema(db, schema(db));
    assert.ok(names(db).includes('items_kept'));
    assert.equal(walCommits(path), 3);
  }));

test('FIX-062 a step that fails leaves the file as it was and keeps its own error', () =>
  withFile((path, open) => {
    const db = open(path);
    assert.throws(
      () =>
        installSchema(db, () => {
          schema(db)();
          throw Error('prerequisite missing');
        }),
      /^Error: prerequisite missing$/
    );
    assert.deepEqual(names(db), []);
    installSchema(db, schema(db));
    assert.equal(names(db).includes('items'), true);
  }));

test('FIX-067 a pass that times out because the database is locked is repeated', () =>
  withFile((path, open) => {
    const db = open(path);
    let calls = 0;
    installSchema(db, () => {
      if (++calls === 2) throw Error('database is locked');
      schema(db)();
    });
    assert.equal(calls, 4);
    assert.ok(names(db).includes('items'));
  }));

test('FIX-067 the switch to WAL mode is repeated while the file is locked', t =>
  withFile((path, open) => {
    const exec = DatabaseSync.prototype.exec;
    let locked = 3;
    t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      if (sql === 'PRAGMA journal_mode=WAL' && locked-- > 0) throw Error('database is locked');
      return exec.call(this, sql);
    });
    assert.equal(open(path).prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(locked, -1);
  }));

test('FIX-067 a file that is not a database is refused and closed again', () =>
  withFile((path, open) => {
    writeFileSync(path, 'not a database '.repeat(100));
    assert.throws(() => open(path), /file is not a database/);
  }));
