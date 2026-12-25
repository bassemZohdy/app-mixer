import { DatabaseSync } from 'node:sqlite';

const sleep = (ms: number) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
const busy = (error: unknown) => /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(String((error as { message?: unknown })?.message ?? error));

/**
 * Run a synchronous, idempotent database step again when it fails because the database is locked, at most `retries` more
 * times with a short pause. Each pass already waits for the connection's busy timeout, so the total wait stays bounded.
 */
function retryWhenBusy<T>(step: () => T, retries = 2): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return step();
    } catch (error) {
      if (!busy(error) || attempt >= retries) throw error;
      sleep(25 + 25 * attempt);
    }
  }
}

/** Run `install` with writes forbidden. It ends normally only when there is nothing left to create or change. */
function installed(db: DatabaseSync, install: () => void): boolean {
  db.exec('PRAGMA query_only=ON');
  try {
    install();
    return true;
  } catch (error) {
    if ((Number((error as { errcode?: unknown }).errcode) & 0xff) === 8) return false; // SQLITE_READONLY
    throw error;
  } finally {
    db.exec('PRAGMA query_only=OFF');
  }
}

/**
 * Create or upgrade the tables of a store in one transaction. `install` must be synchronous and repeatable. Every commit waits for the
 * disk, so with one commit per statement the other processes that open the same new file can wait for longer than the busy timeout on
 * a slow disk ("database is locked"). When nothing is missing this only reads, so opening an existing file does not wait for a writer.
 * A pass that still times out is repeated.
 */
export function installSchema(db: DatabaseSync, install: () => void): void {
  retryWhenBusy(() => {
    if (installed(db, install)) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      install();
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw error;
    }
  });
}

/**
 * Open a database file with the busy timeout set and WAL mode switched on. Switching a new file to WAL mode can fail with
 * "database is locked" at once, without waiting for the busy timeout, when other processes open the same new file at the
 * same moment (workers started together). This retries only that switch, for about as long as the busy timeout, so every
 * opener ends up with the same journal mode. Later statements use the busy timeout as before.
 */
export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (path === ':memory:') return db;
    for (let attempt = 0; ; attempt++) {
      try {
        db.exec('PRAGMA journal_mode=WAL');
        break;
      } catch (error) {
        if (!busy(error) || attempt >= 100) throw error;
        sleep(10 + Math.min(attempt, 40));
      }
    }
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {}
    throw error;
  }
}
