import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { EncryptedBrowserQueue } from '../dist/offline.js';
const scope = { tenantId: 'tenant', applicationId: 'app', principalId: 'alice' };
const key = () => webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const options = (indexedDB, key, scopeValue = scope) => ({ enabled: true, databaseName: 'offline-test', scope: scopeValue, key, indexedDB, crypto: webcrypto });
const request = req =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
const done = tx =>
  new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });

test('separate browser stores preserve a host-issued shared key and reject replacement', async () => {
  const secret = await key(),
    first = await EncryptedBrowserQueue.open(options(new IDBFactory(), secret)),
    second = await EncryptedBrowserQueue.open(options(new IDBFactory(), secret));
  try {
    const a = await first.enqueue('save', 'logical', { value: 1 }, { idempotencyKey: 'shared-key' }),
      b = await second.enqueue('save', 'logical', { value: 1 }, { idempotencyKey: 'shared-key' });
    assert.equal(a.idempotencyKey, b.idempotencyKey);
    assert.equal((await first.enqueue('save', 'logical', { value: 1 })).idempotencyKey, 'shared-key');
    await assert.rejects(first.enqueue('save', 'logical', { value: 1 }, { idempotencyKey: 'other' }), /conflict/);
    await assert.rejects(first.enqueue('save', 'other', { value: 1 }, { idempotencyKey: '' }), /Invalid/);
  } finally {
    first.close();
    second.close();
  }
});

test('requires explicit opt-in and a non-extractable encryption key', async () => {
  const db = new IDBFactory(),
    good = await key(),
    extractable = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  for (const value of [{ ...options(db, good), enabled: false }, { ...options(db, extractable) }, { ...options(db, good), scope: { ...scope, principalId: '' } }])
    await assert.rejects(EncryptedBrowserQueue.open(value), /configuration/);
});

test('persists encrypted intents and deduplicates within the identity partition', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    queue = await EncryptedBrowserQueue.open(options(factory, secret));
  const item = await queue.enqueue('orders.create', 'request-1', { customer: 'sensitive', nested: { b: 2, a: 1 } });
  assert.equal((await queue.enqueue('orders.create', 'request-1', { nested: { a: 1, b: 2 }, customer: 'sensitive' })).id, item.id);
  await assert.rejects(queue.enqueue('orders.create', 'request-1', { customer: 'different' }), /conflict/);
  const other = await EncryptedBrowserQueue.open(options(factory, secret, { ...scope, principalId: 'bob' }));
  assert.notEqual((await other.enqueue('orders.create', 'request-1', { customer: 'other' })).id, item.id);
  assert.equal(await other.get(item.id), undefined);
  const rawdb = await request(factory.open('offline-test', 3)),
    tx = rawdb.transaction('offline', 'readonly'),
    ended = done(tx),
    rows = await request(tx.objectStore('offline').getAll());
  await ended;
  assert.equal(rows.length, 2);
  assert.doesNotMatch(JSON.stringify(rows), /sensitive|orders.create|request-1|alice/);
  rawdb.close();
  queue.close();
  const reopened = await EncryptedBrowserQueue.open(options(factory, secret));
  assert.equal((await reopened.get(item.id)).payload.customer, 'sensitive');
  const wrong = await EncryptedBrowserQueue.open(options(factory, await key()));
  await assert.rejects(wrong.get(item.id), /authenticate/);
  reopened.close();
  other.close();
  wrong.close();
});

test('two tabs cannot claim the same intent and ambiguous results require reconciliation', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    a = await EncryptedBrowserQueue.open(options(factory, secret)),
    b = await EncryptedBrowserQueue.open(options(factory, secret));
  try {
    const item = await a.enqueue('save', 'key', { value: 1 });
    const claims = await Promise.allSettled([a.transition(item.id, 1, 'claim'), b.transition(item.id, 1, 'claim')]);
    assert.equal(claims.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(claims.filter(x => x.status === 'rejected').length, 1);
    const running = await a.get(item.id);
    assert.equal(running.status, 'running');
    assert.equal(running.attempts, 1);
    const uncertain = await a.transition(item.id, running.version, 'uncertain');
    await assert.rejects(a.transition(item.id, uncertain.version, 'claim'), /transition/);
    const reconciled = await b.transition(item.id, uncertain.version, 'reconcileNotApplied');
    assert.equal(reconciled.status, 'pending');
    const replay = await a.transition(item.id, reconciled.version, 'claim');
    assert.equal(replay.idempotencyKey, item.idempotencyKey);
    assert.equal(replay.attempts, 2);
    assert.equal((await b.transition(item.id, replay.version, 'succeed')).status, 'succeeded');
  } finally {
    a.close();
    b.close();
  }
});

test('terminal payload retirement keeps an encrypted request fence across tabs and key rotation', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key(),
    a = await EncryptedBrowserQueue.open(options(factory, oldKey)),
    b = await EncryptedBrowserQueue.open(options(factory, oldKey)),
    other = await EncryptedBrowserQueue.open(options(factory, oldKey, { ...scope, principalId: 'bob' }));
  try {
    const item = await a.enqueue('save', 'retired-key', { private: 'sensitive payload' }),
      otherItem = await other.enqueue('save', 'retired-key', { private: 'other tenant' });
    await assert.rejects(a.retire(item.id, item.version), /Invalid offline retirement/);
    const running = await a.transition(item.id, item.version, 'claim');
    await assert.rejects(a.retire(item.id, running.version), /Invalid offline retirement/);
    const completed = await a.transition(item.id, running.version, 'succeed');
    const retired = await a.retire(item.id, completed.version);
    assert.equal(retired.status, 'retired');
    assert.equal(retired.retiredFrom, 'succeeded');
    assert.deepEqual(retired.payload, {});
    assert.equal(retired.version, completed.version + 1);
    assert.deepEqual(await b.retire(item.id, completed.version), retired);
    await assert.rejects(b.transition(item.id, completed.version, 'claim'), /version conflict/);
    await assert.rejects(a.enqueue('save', 'retired-key', { private: 'sensitive payload' }), /retired/);
    await assert.rejects(a.enqueue('save', 'retired-key', {}), /retired/);
    assert.equal((await other.get(otherItem.id)).payload.private, 'other tenant');
    assert.equal((await a.list())[0].status, 'retired');
    assert.equal(await a.rotateKey(newKey), 1);
    await assert.rejects(b.list(), /key changed/);
    const reopened = await EncryptedBrowserQueue.open(options(factory, newKey));
    try {
      assert.deepEqual((await reopened.get(item.id)).payload, {});
      await assert.rejects(reopened.enqueue('save', 'retired-key', { private: 'sensitive payload' }), /retired/);
    } finally {
      reopened.close();
    }
  } finally {
    a.close();
    b.close();
    other.close();
  }
});

test('retirement retains a rollback-protected fence and rejects stale versions', async () => {
  const factory = new IDBFactory(),
    secret = await key();
  let floor = 0;
  const anchor = {
      read: async () => floor,
      advance: async value => {
        floor = Math.max(floor, value);
      }
    },
    config = { ...options(factory, secret), rollbackAnchor: anchor },
    queue = await EncryptedBrowserQueue.open(config);
  try {
    const item = await queue.enqueue('save', 'key', { secret: 'payload' }),
      discarded = await queue.transition(item.id, item.version, 'discard');
    await assert.rejects(queue.retire(item.id, item.version), /version conflict/);
    const before = floor,
      retired = await queue.retire(item.id, discarded.version);
    assert.equal(retired.retiredFrom, 'discarded');
    assert.ok(floor > before);
    assert.equal((await queue.get(item.id)).status, 'retired');
    await assert.rejects(queue.enqueue('save', 'key', { secret: 'payload' }), /retired/);
  } finally {
    queue.close();
  }
});

test('retiring a discarded conflict does not recreate its replacement', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    queue = await EncryptedBrowserQueue.open(options(factory, secret));
  try {
    const item = await queue.enqueue('save', 'original', { text: 'old' }),
      running = await queue.transition(item.id, item.version, 'claim'),
      conflict = await queue.transition(item.id, running.version, 'conflict'),
      replacement = await queue.resolveConflict(item.id, conflict.version, 'replacement', { text: 'new' }),
      discarded = await queue.get(item.id);
    const retired = await queue.retire(item.id, discarded.version);
    assert.equal(retired.retiredFrom, 'discarded');
    assert.equal(retired.replacementId, undefined);
    await assert.rejects(queue.resolveConflict(item.id, conflict.version, 'replacement', { text: 'new' }), /Invalid conflict resolution|version conflict/);
    await assert.rejects(queue.enqueue('save', 'original', { text: 'old' }), /retired/);
    assert.deepEqual((await queue.get(replacement.id)).payload, { text: 'new' });
    assert.equal((await queue.list()).length, 2);
  } finally {
    queue.close();
  }
});

test('ciphertext and authenticated metadata tampering are rejected', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    queue = await EncryptedBrowserQueue.open(options(factory, secret)),
    item = await queue.enqueue('save', 'key', { value: 'secret' });
  const db = await request(factory.open('offline-test', 3)),
    tx = db.transaction('offline', 'readwrite'),
    ended = done(tx),
    store = tx.objectStore('offline'),
    entry = await request(store.get(item.id));
  new Uint8Array(entry.ciphertext)[0] ^= 1;
  store.put(entry);
  await ended;
  try {
    await assert.rejects(queue.get(item.id), /authenticate/);
    await assert.rejects(queue.list(), /authenticate/);
  } finally {
    db.close();
    queue.close();
  }
});

test('browser queue snapshots its scope before asynchronous initialization', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    mutable = { ...scope };
  const opening = EncryptedBrowserQueue.open({ enabled: true, databaseName: 'scope-snapshot', scope: mutable, key: secret, indexedDB: factory, crypto: webcrypto });
  mutable.principalId = 'other';
  const queue = await opening;
  try {
    assert.deepEqual(queue.getScope(), scope);
    const exposed = queue.getScope();
    exposed.tenantId = 'changed';
    assert.deepEqual(queue.getScope(), scope);
  } finally {
    queue.close();
  }
});

test('conflict replacement atomically links a new intent and is safe to retry', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    a = await EncryptedBrowserQueue.open(options(factory, secret)),
    b = await EncryptedBrowserQueue.open(options(factory, secret));
  try {
    const original = await a.enqueue('save', 'first', { name: 'stale' }),
      running = await a.transition(original.id, 1, 'claim'),
      conflict = await a.transition(original.id, running.version, 'conflict');
    await assert.rejects(a.resolveConflict(original.id, conflict.version, 'first', { name: 'new' }), /Invalid/);
    const resolved = await a.resolveConflict(original.id, conflict.version, 'replacement', { name: 'merged' });
    assert.notEqual(resolved.id, original.id);
    assert.notEqual(resolved.idempotencyKey, original.idempotencyKey);
    assert.equal(resolved.status, 'pending');
    const archived = await b.get(original.id);
    assert.equal(archived.status, 'discarded');
    assert.equal(archived.replacementId, resolved.id);
    assert.equal((await b.resolveConflict(original.id, conflict.version, 'replacement', { name: 'merged' })).id, resolved.id);
    await assert.rejects(b.resolveConflict(original.id, conflict.version, 'replacement', { name: 'different' }), /conflict/);
    await assert.rejects(b.resolveConflict(original.id, conflict.version, 'different', { name: 'merged' }), /version conflict/);
    assert.equal((await a.list()).length, 2);
  } finally {
    a.close();
    b.close();
  }
});

test('competing conflict resolutions create only one replacement', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    a = await EncryptedBrowserQueue.open(options(factory, secret)),
    b = await EncryptedBrowserQueue.open(options(factory, secret));
  try {
    const item = await a.enqueue('save', 'first', {}),
      running = await a.transition(item.id, 1, 'claim'),
      conflict = await a.transition(item.id, running.version, 'conflict');
    const results = await Promise.allSettled([a.resolveConflict(item.id, conflict.version, 'one', { a: 1 }), b.resolveConflict(item.id, conflict.version, 'two', { a: 2 })]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    const entries = await a.list();
    assert.equal(entries.length, 2);
    assert.equal(entries.filter(entry => entry.status === 'pending').length, 1);
    assert.equal(entries.find(entry => entry.id === item.id).status, 'discarded');
  } finally {
    a.close();
    b.close();
  }
});

test('queue key rotation preserves intents, links and idempotent conflict retries', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key(),
    queue = await EncryptedBrowserQueue.open(options(factory, oldKey)),
    other = await EncryptedBrowserQueue.open(options(factory, oldKey, { ...scope, principalId: 'bob' }));
  try {
    const original = await queue.enqueue('save', 'first', { name: 'old' }),
      running = await queue.transition(original.id, 1, 'claim'),
      conflict = await queue.transition(original.id, running.version, 'conflict'),
      replacement = await queue.resolveConflict(original.id, conflict.version, 'next', { name: 'new' }),
      otherItem = await other.enqueue('save', 'other', { value: 2 }),
      before = await queue.list();
    assert.equal(await queue.rotateKey(newKey), 2);
    await assert.rejects(EncryptedBrowserQueue.open(options(factory, oldKey)), /authenticate/);
    const reopened = await EncryptedBrowserQueue.open(options(factory, newKey));
    try {
      const after = await reopened.list();
      for (const item of before) {
        const changed = after.find(x => x.id === item.id);
        assert.deepEqual(changed, { ...item, version: item.version + 1 });
      }
      assert.equal((await reopened.resolveConflict(original.id, conflict.version, 'next', { name: 'new' })).id, replacement.id);
      await assert.rejects(reopened.resolveConflict(original.id, conflict.version, 'next', { name: 'wrong' }), /conflict/);
      assert.equal((await other.get(otherItem.id)).payload.value, 2);
    } finally {
      reopened.close();
    }
  } finally {
    queue.close();
    other.close();
  }
});

test('rotation rejects active operations and invalid keys', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key(),
    queue = await EncryptedBrowserQueue.open(options(factory, oldKey));
  try {
    const item = await queue.enqueue('save', 'one', {}),
      running = await queue.transition(item.id, 1, 'claim');
    await assert.rejects(queue.rotateKey(newKey), /running operations/);
    assert.equal((await queue.get(item.id)).version, running.version);
    const extractable = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    await assert.rejects(queue.rotateKey(extractable), /Invalid offline queue key/);
    await queue.transition(item.id, running.version, 'uncertain');
    assert.equal(await queue.rotateKey(newKey), 1);
  } finally {
    queue.close();
  }
});

test('rotation rejects concurrent queue changes without partial re-encryption', async () => {
  for (const action of ['claim', 'enqueue']) {
    const factory = new IDBFactory(),
      oldKey = await key(),
      newKey = await key();
    let armed = false,
      resume,
      started;
    const gate = new Promise(r => (resume = r)),
      ready = new Promise(r => (started = r)),
      slow = {
        subtle: {
          digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
          decrypt: webcrypto.subtle.decrypt.bind(webcrypto.subtle),
          encrypt: async (...args) => {
            if (armed) {
              started();
              await gate;
            }
            return webcrypto.subtle.encrypt(...args);
          }
        },
        getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
        randomUUID: webcrypto.randomUUID.bind(webcrypto)
      };
    const rotating = await EncryptedBrowserQueue.open({ ...options(factory, oldKey), crypto: slow }),
      other = await EncryptedBrowserQueue.open(options(factory, oldKey));
    try {
      const first = await rotating.enqueue('save', 'one', { value: 1 });
      await rotating.enqueue('save', 'two', { value: 2 });
      armed = true;
      const pending = rotating.rotateKey(newKey);
      await ready;
      if (action === 'claim') await other.transition(first.id, 1, 'claim');
      else await other.enqueue('save', 'three', { value: 3 });
      resume();
      await assert.rejects(pending, /changed during rotation/);
      const entries = await other.list();
      assert.equal(entries.length, action === 'claim' ? 2 : 3);
      assert.equal(entries.find(item => item.id === first.id).status, action === 'claim' ? 'running' : 'pending');
      const wrong = await EncryptedBrowserQueue.open(options(factory, newKey));
      try {
        await assert.rejects(wrong.list(), /authenticate/);
      } finally {
        wrong.close();
      }
    } finally {
      rotating.close();
      other.close();
    }
  }
});

test('encryption failure during rotation leaves the original partition intact', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key();
  let armed = false,
    count = 0;
  const failing = {
      subtle: {
        digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
        decrypt: webcrypto.subtle.decrypt.bind(webcrypto.subtle),
        encrypt: async (...args) => {
          if (armed && ++count === 2) throw Error('encryption failed');
          return webcrypto.subtle.encrypt(...args);
        }
      },
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      randomUUID: webcrypto.randomUUID.bind(webcrypto)
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, oldKey), crypto: failing });
  try {
    await queue.enqueue('save', 'one', { value: 1 });
    await queue.enqueue('save', 'two', { value: 2 });
    const before = await queue.list();
    armed = true;
    await assert.rejects(queue.rotateKey(newKey), /encryption failed/);
    assert.deepEqual(await queue.list(), before);
  } finally {
    queue.close();
  }
});

test('rotation fences stale tabs and authenticates the key even for an empty partition', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key(),
    rotating = await EncryptedBrowserQueue.open(options(factory, oldKey)),
    stale = await EncryptedBrowserQueue.open(options(factory, oldKey));
  try {
    assert.equal(await rotating.rotateKey(newKey), 0);
    await assert.rejects(stale.enqueue('save', 'stale', {}), /key changed/);
    await assert.rejects(stale.list(), /key changed/);
    await assert.rejects(EncryptedBrowserQueue.open(options(factory, oldKey)), /authenticate/);
    const fresh = await EncryptedBrowserQueue.open(options(factory, newKey));
    try {
      const item = await fresh.enqueue('save', 'fresh', {});
      assert.equal((await fresh.get(item.id)).requestKey, 'fresh');
      assert.equal((await fresh.list()).length, 1);
    } finally {
      fresh.close();
    }
  } finally {
    rotating.close();
    stale.close();
  }
});

test('an enqueue delayed before its transaction cannot write after rotation', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key();
  let armed = false,
    resume,
    started;
  const gate = new Promise(r => (resume = r)),
    ready = new Promise(r => (started = r)),
    slow = {
      subtle: {
        digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
        decrypt: webcrypto.subtle.decrypt.bind(webcrypto.subtle),
        encrypt: async (...args) => {
          if (armed) {
            started();
            await gate;
          }
          return webcrypto.subtle.encrypt(...args);
        }
      },
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      randomUUID: webcrypto.randomUUID.bind(webcrypto)
    };
  const stale = await EncryptedBrowserQueue.open({ ...options(factory, oldKey), crypto: slow }),
    rotating = await EncryptedBrowserQueue.open(options(factory, oldKey));
  try {
    await rotating.enqueue('save', 'original', {});
    armed = true;
    const pending = stale.enqueue('save', 'late', {});
    await ready;
    assert.equal(await rotating.rotateKey(newKey), 1);
    resume();
    await assert.rejects(pending, /key changed/);
    const fresh = await EncryptedBrowserQueue.open(options(factory, newKey));
    try {
      assert.deepEqual(
        (await fresh.list()).map(x => x.requestKey),
        ['original']
      );
    } finally {
      fresh.close();
    }
  } finally {
    resume();
    stale.close();
    rotating.close();
  }
});

test('a read delayed during decryption is rejected after rotation', async () => {
  const factory = new IDBFactory(),
    oldKey = await key(),
    newKey = await key();
  let armed = false,
    resume,
    started;
  const gate = new Promise(r => (resume = r)),
    ready = new Promise(r => (started = r)),
    slow = {
      subtle: {
        digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
        encrypt: webcrypto.subtle.encrypt.bind(webcrypto.subtle),
        decrypt: async (...args) => {
          if (armed) {
            started();
            await gate;
          }
          return webcrypto.subtle.decrypt(...args);
        }
      },
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      randomUUID: webcrypto.randomUUID.bind(webcrypto)
    };
  const stale = await EncryptedBrowserQueue.open({ ...options(factory, oldKey), crypto: slow }),
    rotating = await EncryptedBrowserQueue.open(options(factory, oldKey));
  try {
    await rotating.enqueue('save', 'original', {});
    armed = true;
    const pending = stale.list();
    await ready;
    await rotating.rotateKey(newKey);
    resume();
    await assert.rejects(pending, /key changed/);
  } finally {
    resume();
    stale.close();
    rotating.close();
  }
});

test('rollback anchor detects restored queue snapshots and tolerates concurrent tabs and anchor outages', async () => {
  const factory = new IDBFactory(),
    queueKey = await key(),
    floor = { value: 0, fail: false, calls: 0 },
    anchor = {
      read: async () => floor.value,
      advance: async n => {
        floor.calls++;
        if (floor.fail) throw Error('anchor offline');
        floor.value = Math.max(floor.value, n);
      }
    },
    open = (k = queueKey, a = anchor) => EncryptedBrowserQueue.open({ ...options(factory, k), rollbackAnchor: a });
  const snapshot = async () => {
    const db = await request(factory.open('offline-test'));
    try {
      const tx = db.transaction('offline', 'readonly'),
        all = request(tx.objectStore('offline').getAll());
      await done(tx);
      return await all;
    } finally {
      db.close();
    }
  };
  const restore = async records => {
    const db = await request(factory.open('offline-test'));
    try {
      const tx = db.transaction('offline', 'readwrite'),
        store = tx.objectStore('offline');
      store.clear();
      for (const value of records) store.put(value);
      await done(tx);
    } finally {
      db.close();
    }
  };
  for (const bad of [{}, { read: async () => 0 }, { read: 1, advance: async () => {} }])
    await assert.rejects(EncryptedBrowserQueue.open({ ...options(factory, queueKey), rollbackAnchor: bad }), /Invalid encrypted offline storage configuration/);
  let queue = await open(),
    tab = await open();
  const first = await queue.enqueue('save', 'one', { n: 1 });
  assert.equal(floor.value, 1);
  assert.deepEqual(await queue.enqueue('save', 'one', { n: 1 }), first);
  assert.equal(floor.value, 1);
  const old = await snapshot();
  const [claimed, second] = await Promise.all([queue.transition(first.id, 1, 'claim'), tab.enqueue('save', 'two', { n: 2 })]);
  assert.equal(claimed.status, 'running');
  assert.equal(second.status, 'pending');
  assert.equal(floor.value, 3);
  await queue.transition(first.id, claimed.version, 'succeed');
  assert.equal(floor.value, 4);
  queue.close();
  tab.close();
  const current = await snapshot();
  await restore(old);
  await assert.rejects(open(), /rollback detected/);
  await restore(current.filter(value => !String(value.id).startsWith('@queue-counter:')));
  await assert.rejects(open(), /rollback detected/);
  const counter = current.find(value => String(value.id).startsWith('@queue-counter:'));
  await restore(current.map(value => (value === counter ? { ...value, counter: 9 } : value)));
  await assert.rejects(open(), /Invalid offline queue counter/);
  await restore(current);
  queue = await open();
  assert.equal((await queue.get(first.id)).status, 'succeeded');
  floor.fail = true;
  const third = await queue.enqueue('save', 'three', { n: 3 });
  assert.equal(third.status, 'pending');
  assert.equal(queue.hasPendingRollbackAnchor(), true);
  assert.equal(floor.value, 4);
  await assert.rejects(queue.syncRollbackAnchor(), /anchor offline/);
  floor.fail = false;
  assert.equal(await queue.syncRollbackAnchor(), 5);
  assert.equal(queue.hasPendingRollbackAnchor(), false);
  assert.equal(floor.value, 5);
  const nextKey = await key();
  await queue.rotateKey(nextKey);
  assert.equal(floor.value, 6);
  await assert.rejects(open(queueKey), /Cannot authenticate/);
  queue = await open(nextKey);
  assert.equal((await queue.list()).length, 3);
  queue.close();
  floor.value = 50;
  await assert.rejects(open(nextKey), /rollback detected/);
  const plain = await EncryptedBrowserQueue.open(options(factory, nextKey));
  const before = (await snapshot()).find(value => String(value.id).startsWith('@queue-counter:')).counter;
  await plain.enqueue('save', 'four', { n: 4 });
  assert.equal((await snapshot()).find(value => String(value.id).startsWith('@queue-counter:')).counter, before);
  plain.close();
  await assert.rejects(EncryptedBrowserQueue.open({ ...options(factory, nextKey), rollbackAnchor: { read: async () => -1, advance: async () => {} } }), /Invalid offline rollback anchor/);
  await assert.rejects(
    EncryptedBrowserQueue.open({
      ...options(factory, nextKey),
      rollbackAnchor: {
        read: async () => {
          throw Error('down');
        },
        advance: async () => {}
      }
    }),
    /down/
  );
});

test('rollback counter serializes contending tabs without losing writes', async () => {
  const factory = new IDBFactory(),
    queueKey = await key();
  let floor = 0;
  const anchor = {
      read: async () => floor,
      advance: async n => {
        floor = Math.max(floor, n);
      }
    },
    tabs = await Promise.all(Array.from({ length: 4 }, () => EncryptedBrowserQueue.open({ ...options(factory, queueKey), rollbackAnchor: anchor })));
  try {
    const results = await Promise.all(Array.from({ length: 24 }, (_, i) => tabs[i % 4].enqueue('save', 'request-' + i, { i })));
    assert.equal(new Set(results.map(item => item.id)).size, 24);
    assert.equal(floor, 24);
    assert.equal((await tabs[0].list()).length, 24);
  } finally {
    for (const tab of tabs) tab.close();
  }
});

test('open queues reject restored snapshots before reading, dispatch transitions or writes', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    next = await key();
  let floor = 0;
  const anchor = {
      async read() {
        return floor;
      },
      async advance(value) {
        floor = Math.max(floor, value);
      }
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor }),
    db = await request(factory.open('offline-test'));
  const snapshot = async () => {
      const tx = db.transaction('offline', 'readonly'),
        result = request(tx.objectStore('offline').getAll());
      await done(tx);
      return result;
    },
    restore = async rows => {
      const tx = db.transaction('offline', 'readwrite'),
        store = tx.objectStore('offline');
      store.clear();
      for (const row of rows) store.put(row);
      await done(tx);
    };
  try {
    const item = await queue.enqueue('save', 'first', { n: 1 }),
      old = await snapshot(),
      claimed = await queue.transition(item.id, item.version, 'claim');
    await queue.transition(item.id, claimed.version, 'succeed');
    const current = await snapshot();
    assert.equal(floor, 3);
    await restore(old);
    await assert.rejects(queue.get(item.id), /rollback detected/);
    await assert.rejects(queue.list(), /rollback detected/);
    await assert.rejects(queue.transition(item.id, 1, 'claim'), /rollback detected/);
    await assert.rejects(queue.enqueue('save', 'another', {}), /rollback detected/);
    await assert.rejects(queue.rotateKey(next), /rollback detected/);
    await assert.rejects(queue.syncRollbackAnchor(), /rollback detected/);
    assert.equal(floor, 3);
    await restore(current);
    assert.equal((await queue.get(item.id)).status, 'succeeded');
  } finally {
    db.close();
    queue.close();
  }
});

test('FIX-071 every device needs a rollback floor of its own: with a shared one the queue of a second device looks rolled back', async () => {
  const secret = await key(),
    floors = new Map(),
    phone = new IDBFactory(),
    tablet = new IDBFactory();
  const open = (device, floor = device) =>
    EncryptedBrowserQueue.open({
      ...options(device, secret),
      rollbackAnchor: { read: async () => floors.get(floor) ?? 0, advance: async counter => floors.set(floor, Math.max(counter, floors.get(floor) ?? 0)) }
    });
  const first = await open(phone);
  await first.enqueue('save', 'on the phone', { value: 1 });
  await assert.rejects(open(tablet, phone), /Offline queue rollback detected/);
  const second = await open(tablet);
  await second.enqueue('save', 'on the tablet', { value: 2 });
  assert.deepEqual([(await first.list()).length, (await second.list()).length], [1, 1]);
  first.close();
  second.close();
});

test('queue anchor callbacks are snapshotted and outage checks fail closed', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    anchor = {
      floor: 0,
      unavailable: false,
      async read() {
        if (this.unavailable) throw Error('anchor down');
        return this.floor;
      },
      async advance(value) {
        this.floor = Math.max(this.floor, value);
      }
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor });
  try {
    anchor.read = async () => {
      throw Error('replaced');
    };
    anchor.advance = async () => {
      throw Error('replaced');
    };
    const item = await queue.enqueue('save', 'first', {});
    assert.equal(anchor.floor, 1);
    anchor.unavailable = true;
    await assert.rejects(queue.get(item.id), /anchor down/);
    await assert.rejects(queue.list(), /anchor down/);
    await assert.rejects(queue.enqueue('save', 'another', {}), /anchor down/);
    await assert.rejects(queue.syncRollbackAnchor(), /anchor down/);
    anchor.unavailable = false;
    anchor.floor = 2;
    await assert.rejects(queue.syncRollbackAnchor(), /rollback detected/);
    anchor.floor = -1;
    await assert.rejects(queue.syncRollbackAnchor(), /Invalid offline rollback anchor/);
    anchor.floor = 1;
    assert.equal((await queue.get(item.id)).status, 'pending');
  } finally {
    queue.close();
  }
});

test('queue anchor synchronization cannot succeed after another tab rotates the key', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    next = await key();
  let floor = 0,
    armed = false,
    release,
    started;
  const gate = new Promise(resolve => (release = resolve)),
    ready = new Promise(resolve => (started = resolve)),
    anchor = {
      async read() {
        return floor;
      },
      async advance(value) {
        if (armed && value === 1) {
          started();
          await gate;
        }
        floor = Math.max(floor, value);
      }
    },
    first = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor }),
    second = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor });
  try {
    await first.enqueue('save', 'first', {});
    armed = true;
    const syncing = first.syncRollbackAnchor();
    await ready;
    assert.equal(await second.rotateKey(next), 1);
    release();
    await assert.rejects(syncing, /key changed/);
    assert.equal(floor, 2);
    const reopened = await EncryptedBrowserQueue.open({ ...options(factory, next), rollbackAnchor: anchor });
    try {
      assert.equal((await reopened.list()).length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    release();
    first.close();
    second.close();
  }
});

test('anchored enqueue snapshots the payload before waiting for the host', async () => {
  const factory = new IDBFactory(),
    secret = await key();
  let floor = 0,
    armed = false,
    release,
    started;
  const gate = new Promise(resolve => (release = resolve)),
    ready = new Promise(resolve => (started = resolve)),
    anchor = {
      async read() {
        if (armed) {
          armed = false;
          started();
          await gate;
        }
        return floor;
      },
      async advance(value) {
        floor = Math.max(floor, value);
      }
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor });
  try {
    const payload = { nested: { value: 'original' } };
    armed = true;
    const pending = queue.enqueue('save', 'first', payload);
    await ready;
    payload.nested.value = 'changed';
    release();
    const item = await pending;
    assert.equal(item.payload.nested.value, 'original');
    assert.equal((await queue.get(item.id)).payload.nested.value, 'original');
  } finally {
    release();
    queue.close();
  }
});

test('anchored queue detects selective restoration, deletion and partition changes', async () => {
  const factory = new IDBFactory(),
    secret = await key();
  let floor = 0;
  const anchor = {
      async read() {
        return floor;
      },
      async advance(value) {
        floor = Math.max(floor, value);
      }
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor }),
    db = await request(factory.open('offline-test'));
  const snapshot = async () => {
      const tx = db.transaction('offline', 'readonly'),
        rows = request(tx.objectStore('offline').getAll());
      await done(tx);
      return rows;
    },
    restore = async rows => {
      const tx = db.transaction('offline', 'readwrite'),
        store = tx.objectStore('offline');
      store.clear();
      for (const row of rows) store.put(row);
      await done(tx);
    };
  try {
    const item = await queue.enqueue('save', 'first', { v: 1 }),
      old = await snapshot(),
      oldEntry = old.find(row => row.id === item.id),
      claimed = await queue.transition(item.id, item.version, 'claim');
    await queue.transition(item.id, claimed.version, 'succeed');
    const current = await snapshot(),
      entry = current.find(row => row.id === item.id);
    for (const replacement of [oldEntry, undefined, { ...entry, partition: 'other' }]) {
      await restore([...current.filter(row => row.id !== item.id), ...(replacement ? [replacement] : [])]);
      await assert.rejects(queue.get(item.id), /integrity mismatch/);
      await assert.rejects(queue.list(), /integrity mismatch/);
      await assert.rejects(queue.enqueue('save', 'another', {}), /integrity mismatch/);
      await assert.rejects(EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor }), /integrity mismatch/);
    }
    await restore(current);
    assert.equal((await queue.get(item.id)).status, 'succeeded');
  } finally {
    db.close();
    queue.close();
  }
});

test('legacy queue counters upgrade on mutation and remain bound across key rotation', async () => {
  const factory = new IDBFactory(),
    secret = await key(),
    next = await key();
  let floor = 0;
  const anchor = {
      async read() {
        return floor;
      },
      async advance(value) {
        floor = Math.max(floor, value);
      }
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor }),
    db = await request(factory.open('offline-test'));
  const snapshot = async () => {
      const tx = db.transaction('offline', 'readonly'),
        rows = request(tx.objectStore('offline').getAll());
      await done(tx);
      return rows;
    },
    restore = async rows => {
      const tx = db.transaction('offline', 'readwrite'),
        store = tx.objectStore('offline');
      store.clear();
      for (const row of rows) store.put(row);
      await done(tx);
    };
  try {
    const item = await queue.enqueue('save', 'first', {}),
      legacy = await snapshot(),
      counter = legacy.find(row => row.id.startsWith('@queue-counter:')),
      partition = counter.id.slice('@queue-counter:'.length),
      iv = webcrypto.getRandomValues(new Uint8Array(12));
    counter.iv = iv;
    counter.ciphertext = await webcrypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(JSON.stringify(['queue-counter-v1', partition, counter.counter])) },
      secret,
      new TextEncoder().encode('queue-counter-v1')
    );
    await restore(legacy);
    assert.equal((await queue.get(item.id)).status, 'pending');
    const claimed = await queue.transition(item.id, 1, 'claim');
    await queue.transition(item.id, claimed.version, 'release');
    const upgraded = await snapshot();
    await restore(legacy);
    await assert.rejects(queue.list(), /rollback detected/);
    await restore(upgraded);
    assert.equal(await queue.rotateKey(next), 1);
    const reopened = await EncryptedBrowserQueue.open({ ...options(factory, next), rollbackAnchor: anchor });
    try {
      const rotated = await snapshot();
      await restore(rotated.filter(row => row.id !== item.id));
      await assert.rejects(reopened.list(), /integrity mismatch/);
      await restore(rotated);
      assert.equal((await reopened.list())[0].status, 'pending');
    } finally {
      reopened.close();
    }
  } finally {
    db.close();
    queue.close();
  }
});

test('anchored conflict resolution binds both linked records and remains idempotent', async () => {
  const factory = new IDBFactory(),
    secret = await key();
  let floor = 0;
  const anchor = {
      async read() {
        return floor;
      },
      async advance(value) {
        floor = Math.max(floor, value);
      }
    },
    queue = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor });
  try {
    const item = await queue.enqueue('save', 'first', { v: 1 }),
      running = await queue.transition(item.id, item.version, 'claim'),
      conflict = await queue.transition(item.id, running.version, 'conflict'),
      replacement = await queue.resolveConflict(item.id, conflict.version, 'second', { v: 2 });
    assert.equal(floor, 4);
    assert.deepEqual(await queue.resolveConflict(item.id, conflict.version, 'second', { v: 2 }), replacement);
    assert.equal(floor, 4);
    const records = await queue.list();
    assert.equal(records.find(row => row.id === item.id).replacementId, replacement.id);
    assert.equal(records.find(row => row.id === replacement.id).status, 'pending');
  } finally {
    queue.close();
  }
});

test('contended queue retries preserve the original payload and shared request key', async () => {
  const factory = new IDBFactory(),
    secret = await key();
  let floor = 0,
    armed = false,
    started,
    release;
  const anchor = {
      async read() {
        return floor;
      },
      async advance(value) {
        floor = Math.max(floor, value);
      }
    },
    slow = {
      subtle: {
        digest: webcrypto.subtle.digest.bind(webcrypto.subtle),
        decrypt: webcrypto.subtle.decrypt.bind(webcrypto.subtle),
        encrypt: async (...args) => {
          if (armed && new TextDecoder().decode(args[2]).startsWith('queue-counter-v2:')) {
            armed = false;
            started();
            await new Promise(resolve => (release = resolve));
          }
          return webcrypto.subtle.encrypt(...args);
        }
      },
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      randomUUID: webcrypto.randomUUID.bind(webcrypto)
    },
    first = await EncryptedBrowserQueue.open({ ...options(factory, secret), crypto: slow, rollbackAnchor: anchor }),
    second = await EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor });
  try {
    let ready = new Promise(resolve => (started = resolve));
    armed = true;
    const payload = { nested: { value: 'original' } },
      shared = { idempotencyKey: 'original-key' },
      pending = first.enqueue('save', 'first', payload, shared);
    await ready;
    await second.enqueue('save', 'competitor', {});
    payload.nested.value = 'changed';
    shared.idempotencyKey = 'changed-key';
    release();
    const item = await pending;
    assert.equal(item.payload.nested.value, 'original');
    assert.equal(item.idempotencyKey, 'original-key');
    const running = await first.transition(item.id, item.version, 'claim'),
      conflict = await first.transition(item.id, running.version, 'conflict');
    ready = new Promise(resolve => (started = resolve));
    armed = true;
    const replacementPayload = { nested: { value: 'before' } },
      resolving = first.resolveConflict(item.id, conflict.version, 'replacement', replacementPayload);
    await ready;
    await second.enqueue('save', 'competitor-2', {});
    replacementPayload.nested.value = 'after';
    release();
    const replacement = await resolving;
    assert.equal(replacement.payload.nested.value, 'before');
    assert.equal((await first.get(replacement.id)).payload.nested.value, 'before');
  } finally {
    release?.();
    first.close();
    second.close();
  }
});

// TASK-002.3.1
test('rollback anchor detects selective substitution and deletion of item envelopes', async () => {
  const factory = new IDBFactory(),
    queueKey = await key(),
    floor = { value: 0 },
    anchor = {
      read: async () => floor.value,
      advance: async n => {
        floor.value = Math.max(floor.value, n);
      }
    },
    open = (k = queueKey) => EncryptedBrowserQueue.open({ ...options(factory, k), rollbackAnchor: anchor });
  const snapshot = async () => {
    const db = await request(factory.open('offline-test'));
    try {
      const tx = db.transaction('offline', 'readonly'),
        all = request(tx.objectStore('offline').getAll());
      await done(tx);
      return await all;
    } finally {
      db.close();
    }
  };
  const write = async (put, remove = []) => {
    const db = await request(factory.open('offline-test'));
    try {
      const tx = db.transaction('offline', 'readwrite'),
        store = tx.objectStore('offline');
      for (const value of put) store.put(value);
      for (const id of remove) store.delete(id);
      await done(tx);
    } finally {
      db.close();
    }
  };
  let queue = await open();
  const first = await queue.enqueue('save', 'one', { n: 1 }),
    second = await queue.enqueue('save', 'two', { n: 2 });
  const oldFirst = (await snapshot()).find(value => value.id === first.id);
  await queue.transition(first.id, 1, 'claim');
  await queue.transition(first.id, 2, 'succeed');
  queue.close();
  const current = await snapshot(),
    currentFirst = current.find(value => value.id === first.id);
  // An older envelope for one item, kept beside the current counter record, decrypts and authenticates on its own; the state digest exposes it.
  await write([oldFirst]);
  await assert.rejects(open(), /integrity mismatch/);
  await write([currentFirst], [second.id]);
  await assert.rejects(open(), /integrity mismatch/);
  await write(current);
  queue = await open();
  assert.equal((await queue.list()).length, 2);
  // Substitution while a queue is open is caught by the next list or write.
  await write([oldFirst]);
  await assert.rejects(queue.list(), /integrity mismatch/);
  await assert.rejects(queue.enqueue('save', 'three', { n: 3 }), /integrity mismatch/);
  await assert.rejects(queue.transition(second.id, 1, 'claim'), /integrity mismatch/);
  await write([currentFirst]);
  assert.equal((await queue.enqueue('save', 'three', { n: 3 })).status, 'pending');
  // Rotation reseals the digest with the new key, and the protection still holds afterwards.
  const nextKey = await key();
  assert.equal(await queue.rotateKey(nextKey), 3);
  queue = await open(nextKey);
  const rotated = await snapshot();
  assert.equal((await queue.list()).length, 3);
  queue.close();
  const rotatedSecond = rotated.find(value => value.id === second.id);
  await write([{ ...rotatedSecond, iv: new Uint8Array(12) }]);
  await assert.rejects(open(nextKey), /integrity mismatch/);
  await write([rotatedSecond]);
  (await open(nextKey)).close();
});

test('purge removes settled items only, bounded by the limit, and stays consistent with the rollback anchor', { timeout: 60000 }, async () => {
  const factory = new IDBFactory(),
    secret = await key();
  let floor = 0;
  const anchor = {
    read: async () => floor,
    advance: async value => {
      floor = Math.max(floor, value);
    }
  };
  const open = () => EncryptedBrowserQueue.open({ ...options(factory, secret), rollbackAnchor: anchor });
  let queue = await open();
  try {
    const items = [];
    for (let n = 0; n < 8; n++) items.push(await queue.enqueue('orders.create', 'request-' + n, { n }));
    // Settle three: two succeed, one is discarded while still pending. Five items stay live.
    for (const item of items.slice(0, 2)) {
      const claimed = await queue.transition(item.id, 1, 'claim');
      await queue.transition(item.id, claimed.version, 'succeed');
    }
    await queue.transition(items[2].id, 1, 'discard');
    for (const bad of [
      { statuses: [], limit: 1 },
      { statuses: ['pending'], limit: 1 },
      { statuses: ['succeeded', 'succeeded'], limit: 1 },
      { statuses: ['succeeded'], limit: 0 },
      { statuses: ['succeeded'], limit: 1001 },
      { statuses: 'succeeded', limit: 1 },
      null
    ])
      await assert.rejects(queue.purge(bad), /Invalid offline retention query/);
    const rawStore = async mode => {
      const db = await new Promise((resolve, reject) => {
        const open = factory.open('offline-test');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const tx = db.transaction('offline', mode);
      return { store: tx.objectStore('offline'), tx, db };
    };
    const saved = await (async () => {
      const { store, tx, db } = await rawStore('readonly');
      const value = await request(store.get(items[0].id));
      await done(tx);
      db.close();
      return value;
    })();
    const before = floor;
    assert.equal(await queue.purge({ statuses: ['succeeded', 'discarded'], limit: 2 }), 2, 'the limit bounds one pass');
    assert.ok(floor > before, 'a purge advances the host floor like any other write');
    assert.equal(await queue.purge({ statuses: ['succeeded', 'discarded', 'exhausted'], limit: 1000 }), 1, 'the remaining settled item');
    assert.equal(await queue.purge({ statuses: ['succeeded'], limit: 1000 }), 0);
    assert.equal((await queue.list()).length, 5, 'live items are never removed');
    assert.equal((await queue.enqueue('orders.create', 'after-purge', {})).status, 'pending', 'a purged queue accepts work');
    // The counter and the digest describe the purged queue, so a reopen succeeds.
    queue.close();
    queue = await open();
    assert.equal((await queue.list()).length, 6);
    // Putting a purged envelope back (an attacker restoring old state) no longer matches the authenticated digest.
    {
      const { store, tx, db } = await rawStore('readwrite');
      store.put(saved);
      await done(tx);
      db.close();
    }
    await assert.rejects(queue.list(), /tampering|integrity|counter|rollback/i);
  } finally {
    queue.close();
  }
});
