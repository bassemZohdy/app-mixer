// FEAT-056: a rollback floor on the device and on the server. The queue has to work without a connection, notice lost and older data as early as the device can
// know, and never report a rollback where nothing is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { EncryptedBrowserQueue } from '../dist/offline.js';
import { createDeviceRollbackAnchor } from '../dist/offline-floor.js';
import { EncryptedPublicationCache } from '../dist/offline-publications.js';
import { copyDatabases, memoryStorage } from './support/browser-storage.mjs';

const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  rolledBack = /Offline queue rollback detected/;

/** A server that remembers one floor, and a phone that keeps its queue and may be without a connection. */
function setUp() {
  const server = { floor: 0, online: true, requests: 0, onRead: undefined, onAdvance: undefined },
    phone = { indexedDB: new IDBFactory(), localStorage: memoryStorage() },
    anchor = (device = phone, name = 'queue') =>
      createDeviceRollbackAnchor({
        name,
        ...device,
        read: async () => {
          if (!server.online) return undefined;
          server.requests++;
          await server.onRead?.();
          return server.floor;
        },
        advance: async counter => {
          if (!server.online) return;
          server.requests++;
          server.floor = Math.max(server.floor, counter);
          server.onAdvance?.();
        }
      }),
    open = (device = phone, rollbackAnchor = anchor(device)) =>
      EncryptedBrowserQueue.open({
        enabled: true,
        databaseName: 'offline',
        key,
        crypto: webcrypto,
        indexedDB: device.indexedDB,
        scope: { tenantId: 'tenant', applicationId: 'app', principalId: 'alice' },
        rollbackAnchor
      }),
    /** Opens the queue, queues the given operations and closes it again. Returns the names of all operations. */
    work = async (names = [], device = phone) => {
      const queue = await open(device);
      try {
        for (const name of names) await queue.enqueue('save', name, { name });
        return (await queue.list()).map(({ payload }) => payload.name).sort();
      } finally {
        queue.close();
      }
    },
    copy = async (device = phone) => ({ indexedDB: await copyDatabases(device.indexedDB), localStorage: memoryStorage(device.localStorage.items) });
  return { server, phone, anchor, open, work, copy };
}

test('FEAT-056 the queue works without a connection, and the server learns the counter at the next contact', async () => {
  const { server, work } = setUp();
  server.online = false;
  assert.deepEqual(await work(['a', 'b']), ['a', 'b']);
  assert.deepEqual([server.floor, server.requests], [0, 0]);
  server.online = true;
  assert.deepEqual(await work(), ['a', 'b']);
  assert.equal(server.floor, 2);
  assert.deepEqual(await work(['c']), ['a', 'b', 'c']);
  assert.equal(server.floor, 3);
});

test('FEAT-056 a browser that has evicted the databases and kept localStorage is noticed without a connection', async () => {
  const { server, phone, work } = setUp();
  await work(['a']);
  server.online = false;
  await assert.rejects(work([], { ...phone, indexedDB: new IDBFactory() }), rolledBack);
});

test('FEAT-056 lost data and an older copy are noticed at the first contact, although more has changed since than was lost', async () => {
  for (const lose of ['everything', 'what came after the backup']) {
    const { server, open, work, copy } = setUp();
    await work(['a']);
    const older = lose === 'everything' ? { indexedDB: new IDBFactory(), localStorage: memoryStorage() } : await copy();
    await work(['b', 'c']);
    assert.equal(server.floor, 3);
    server.online = false;
    const kept = lose === 'everything' ? [] : ['a'];
    assert.deepEqual(await work(['d', 'e', 'f', 'g'], older), [...kept, 'd', 'e', 'f', 'g'], 'without a connection the device cannot know');
    const queue = await open(older);
    server.online = true;
    await assert.rejects(queue.list(), rolledBack, lose);
    await assert.rejects(queue.enqueue('save', 'h', {}), rolledBack, lose);
    queue.close();
    // It stays noticed, whatever the device does without a connection, until someone decides.
    server.online = false;
    await work(['i', 'j'], older);
    server.online = true;
    await assert.rejects(work([], older), rolledBack, lose);
    assert.equal(server.floor, 3, 'the server learns nothing from this copy');
  }
});

test('FEAT-056 after a decision the device goes on with what it has, or starts again', async () => {
  const { server, anchor, work, copy } = setUp();
  await work(['a']);
  const older = await copy();
  await work(['b']);
  await assert.rejects(work([], older), rolledBack);
  // The device alone cannot decide it. The server has to treat it as a new one, which has the floor 0.
  await anchor(older).reset();
  await assert.rejects(work([], older), rolledBack);
  server.floor = 0;
  assert.deepEqual(await work(['c'], older), ['a', 'c']);
  assert.equal(server.floor, 2);
  await new Promise((resolve, reject) => Object.assign(older.indexedDB.deleteDatabase('offline'), { onsuccess: resolve, onerror: reject }));
  await assert.rejects(work([], older), rolledBack);
  server.floor = 0;
  await anchor(older).reset();
  assert.deepEqual(await work(['d'], older), ['d']);
  assert.equal(server.floor, 1);
  // From then on it notices as before.
  const backup = await copy(older);
  await work(['e'], older);
  await assert.rejects(work([], backup), rolledBack);
});

test('FEAT-056 nothing is reported where nothing is missing', async () => {
  const { server, phone, anchor, open, work, copy } = setUp();
  // The answer of the server is lost, or the browser ends before it arrives.
  server.onAdvance = () => {
    throw Error('no answer');
  };
  const queue = await open();
  await queue.enqueue('save', 'a', { name: 'a' });
  assert.equal(queue.hasPendingRollbackAnchor(), true);
  queue.close();
  server.onAdvance = undefined;
  assert.deepEqual(await work(['b']), ['a', 'b']);
  // The browser ends before it has written localStorage to the disk.
  const before = new Map(phone.localStorage.items);
  await work(['c']);
  phone.localStorage = memoryStorage(before);
  assert.equal(await anchor().read(), 3);
  assert.deepEqual(await work(['d']), ['a', 'b', 'c', 'd']);
  // The server gets an older copy of its own data back.
  server.floor = 1;
  assert.deepEqual(await work(), ['a', 'b', 'c', 'd']);
  assert.equal(server.floor, 4);
  // A copy that lacks nothing the server knows of.
  server.online = false;
  const same = await copy();
  await work(['e']);
  server.online = true;
  assert.deepEqual(await work(['f'], same), ['a', 'b', 'c', 'd', 'f']);
  // The phone itself now lacks "f".
  await assert.rejects(work(), rolledBack);
  // The same floor in several tabs, each in the middle of an operation of the other.
  Object.assign(phone, same);
  const tabs = await Promise.all([open(), open(), open()]);
  await Promise.all(tabs.flatMap((tab, index) => [1, 2, 3, 4].map(count => tab.enqueue('save', `tab ${index}-${count}`, { name: 't' }))));
  assert.equal((await tabs[0].list()).length, 17);
  assert.equal(server.floor, 17);
  for (const tab of tabs) tab.close();
  // One tab tells the server more while another waits for its answer, and what is told last is not the highest.
  const other = anchor();
  await other.read();
  server.onRead = () => {
    server.onRead = undefined;
    return other.advance(20);
  };
  assert.equal(await anchor().read(), 20);
  await other.advance(22);
  await other.advance(21);
  assert.equal(await anchor().read(), 22);
  // Each name has a floor of its own.
  server.floor = 0;
  assert.equal(await anchor(phone, 'other').read(), 0);
});

test('FEAT-056 the publication cache has the same floor', async () => {
  const { server, phone, anchor, copy } = setUp();
  const open = device =>
      EncryptedPublicationCache.open({
        enabled: true,
        databaseName: 'publications',
        key,
        crypto: webcrypto,
        indexedDB: device.indexedDB,
        scope: { tenantId: 'tenant', applicationId: 'app', principalId: 'alice', authorizationKey: 'demo', schemaVersion: 1 },
        maxAgeMs: 86400000,
        authorize: () => true,
        compatible: () => true,
        rollbackAnchor: anchor(device, 'publication')
      }),
    store = async (device, version) => {
      const cache = await open(device),
        publication = { version, definition: { id: 'app', schemaVersion: 1 } },
        digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(publication)))).toString('hex');
      try {
        await cache.store(publication, `"${digest}"`);
        return (await cache.read()).publication.version;
      } finally {
        cache.close();
      }
    };
  assert.equal(await store(phone, 1), 1);
  const older = await copy();
  assert.equal(await store(phone, 2), 2);
  server.online = false;
  assert.equal(await store(older, 1), 1);
  assert.equal(await store(older, 1), 1);
  server.online = true;
  await assert.rejects(store(older, 3), /Offline publication rollback detected/);
});

test('FEAT-056 a server that refuses keeps the queue closed, and invalid values are refused', async () => {
  const { phone, open } = setUp(),
    options = { name: 'queue', ...phone, read: async () => 0, advance: async () => {} };
  await assert.rejects(open(phone, createDeviceRollbackAnchor({ ...options, read: () => Promise.reject(Error('403')) })), /403/);
  for (const floor of [-1, 1.5, '1', null, NaN]) await assert.rejects(createDeviceRollbackAnchor({ ...options, read: async () => floor }).read(), /Invalid server rollback floor/);
  const anchor = createDeviceRollbackAnchor(options);
  for (const counter of [-1, 1.5, '1', undefined]) await assert.rejects(anchor.advance(counter), /Invalid device rollback floor/);
  phone.localStorage.setItem('app-mixer-rollback-floors:queue', 'many');
  await assert.rejects(anchor.read(), /Invalid device rollback floor/);
  for (const change of [{ name: ' ' }, { name: 'n'.repeat(257) }, { read: undefined }, { advance: 1 }, { localStorage: undefined }, { indexedDB: undefined }])
    assert.throws(() => createDeviceRollbackAnchor({ ...options, ...change }), /Invalid device rollback anchor configuration/, JSON.stringify(change));
  assert.throws(() => createDeviceRollbackAnchor(), /Invalid device rollback anchor configuration/);
});

test('FEAT-056 in random histories everything that is missing is noticed, and nothing else', async () => {
  let seed = 1,
    noticed = 0,
    accepted = 0;
  const random = limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
  for (let run = 0; run < 25; run++) {
    const { server, open, copy } = setUp(),
      // For every name of a device its floor, the operations that the server has heard of, and the report in which it did.
      floors = new Map(),
      restart = () => ({ indexedDB: new IDBFactory(), localStorage: memoryStorage(), has: [], knows: [], reports: [] });
    let phone = { id: 0, ...restart() },
      devices = 0,
      reports = 0,
      count = 0,
      adding,
      backup;
    const floorOf = device => floors.get(device) ?? { counter: 0, knows: [], report: undefined },
      anchor = () =>
        createDeviceRollbackAnchor({
          name: 'queue',
          ...phone,
          read: async () => (server.online ? floorOf(phone.id).counter : undefined),
          advance: async counter => {
            const before = floorOf(phone.id);
            if (!server.online || counter <= before.counter) return;
            // Every operation raises the counter by one, so it tells which operations the report stands for.
            const state = [phone.knows, phone.has, [...phone.has, adding]].find(({ length }) => length === counter);
            assert.ok(state, `counter ${counter}`);
            floors.set(phone.id, { counter, knows: [...new Set([...before.knows, ...state])], report: ++reports });
            phone.reports = [...phone.reports, reports];
            if (random(5) === 0) throw Error('no answer');
          }
        }),
      stored = async () => {
        const queue = await EncryptedBrowserQueue.open({
          enabled: true,
          databaseName: 'offline',
          key,
          crypto: webcrypto,
          indexedDB: phone.indexedDB,
          scope: { tenantId: 'tenant', applicationId: 'app', principalId: 'alice' }
        });
        try {
          return (await queue.list()).map(({ payload }) => payload.name);
        } finally {
          queue.close();
        }
      };
    for (let step = 0; step < 30; step++) {
      const kind = random(12),
        at = `run ${run}, step ${step}`;
      if (kind === 0) backup = { ...phone, ...(await copy(phone)) };
      else if (kind === 1 && backup) phone = { ...backup, ...(await copy(backup)) };
      else if (kind === 2) phone = random(2) ? { ...phone, ...restart() } : { ...phone, indexedDB: new IDBFactory(), has: [] };
      else if (kind <= 5) server.online = !server.online;
      else {
        const { counter, knows, report } = server.online ? floorOf(phone.id) : floorOf(),
          missing = [...phone.knows, ...knows].filter(name => !phone.has.includes(name)),
          remembered = counter === 0 || phone.reports.includes(report);
        adding = `${run}-${++count}`;
        let problem;
        try {
          const queue = await open(phone, anchor());
          try {
            await queue.enqueue('save', adding, { name: adding });
          } finally {
            queue.close();
          }
        } catch (error) {
          problem = error.message;
        }
        const has = await stored();
        if (missing.length) {
          assert.ok(['Offline queue rollback detected', 'no answer'].includes(problem), `${at}: ${missing} is missing`);
          assert.deepEqual(has, phone.has, at);
        }
        phone = { ...phone, has, knows: Number(phone.localStorage.getItem('app-mixer-rollback-floors:queue')) === has.length ? has : phone.knows };
        if (problem === 'Offline queue rollback detected') {
          assert.ok(missing.length || !remembered, `${at}: nothing is missing`);
          noticed++;
          // Someone decides to go on with what is there. For the server this is a new device.
          if (random(2)) {
            await anchor().reset();
            phone = { ...phone, id: ++devices, knows: [], reports: [] };
          }
        } else if (problem !== 'no answer') {
          assert.equal(problem, undefined, at);
          accepted++;
        }
      }
    }
  }
  assert.ok(noticed > 40 && accepted > 200, `${noticed} noticed, ${accepted} accepted`);
});
