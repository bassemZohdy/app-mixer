// What an offline app does when the browser takes its stored data away because storage is short, and when the platform brings back an older copy of it from
// a backup. Shared by the phones (android-storage-loss.mjs, ios-storage-loss.mjs) and a desktop browser (../test/browser-storage-loss.test.mjs). The app is in
// ../test/support/storage-loss-fixture.mjs. A platform supplies how to open a page, close the browser, and lose or restore the data. No browser evicts cookies,
// so the server still recognises the device by the cookie that it has set, and finds the floor that belongs to it.
import assert from 'node:assert/strict';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  waiting = ['site-1 pending', 'site-2 pending'],
  noticed = { publication: 'Offline publication rollback detected', queue: 'Offline queue rollback detected' };

/**
 * Opens a page of the storage-loss server and returns what it reports. `keepOpen` leaves the browser running. Browsers write localStorage to the disk some
 * seconds after a change, and cookies within half a minute, which matters at the `first` visit.
 * @param {{fixture:any,name:string,open:(url:string)=>Promise<unknown>,close:()=>Promise<unknown>,diagnostics?:()=>Promise<string>,settleMs?:number,firstSettleMs?:number,reportLimitMs?:number}} platform
 */
export async function visit(
  { fixture, name, open, close, diagnostics, settleMs = 10000, firstSettleMs = 40000, reportLimitMs = 120000 },
  path,
  { host = '127.0.0.1', keepOpen = false, first = false } = {}
) {
  const step = new URL(path, 'http://local').searchParams.get('do') ?? 'other';
  Object.assign(fixture, { reports: {}, device: undefined });
  await open(`http://${host}:${fixture.port}${path}`);
  for (const deadline = Date.now() + reportLimitMs; !fixture.reports[step] && Date.now() < deadline;) await pause(100);
  if (!fixture.reports[step]) throw Error(`${path}: ${name} did not report within ${reportLimitMs / 1000} s\n${(await diagnostics?.().catch(() => '')) ?? ''}`);
  const report = { device: fixture.device, ...fixture.reports[step] };
  console.log(path, JSON.stringify(report));
  assert.equal(report.fatal, undefined, `${path}: ${report.fatal}`);
  if (!keepOpen) {
    await pause(first ? firstSettleMs : settleMs);
    await close();
  }
  return report;
}

/**
 * `evict` makes the browser delete the app's data. `ownFloorSurvives` tells whether that leaves localStorage, as Chromium does and WebKit does not.
 */
export async function runEvictionScenario({ evict, ownFloorSurvives, ...platform }) {
  const { fixture, name } = platform;
  let report = await visit(platform, '/app.html?do=start', { first: true });
  assert.deepEqual([report.publication, report.queue], [5, waiting]);
  await evict();
  report = await visit(platform, '/app.html?do=open');
  assert.equal(report.device, 'known', 'the server recognises the device by its cookie');
  assert.equal(report.ownFloor, ownFloorSurvives, 'what is left in localStorage');
  // Without a connection only the device's own floor can tell. Where it was taken along, the app looks like one that was never used, and it works on.
  assert.deepEqual(report.offline, ownFloorSurvives ? noticed : { publication: 'none', queue: [] });
  assert.deepEqual(report.connected, noticed, 'the floor on the server reveals the loss at the first contact');
  assert.equal(report.sent, ownFloorSurvives ? undefined : noticed.queue, 'the worker of the open app stops');
  assert.deepEqual(fixture.deliveries, []);
  report = await visit(platform, '/app.html?do=again');
  assert.deepEqual([report.publication, report.queue], [5, waiting], 'the app works again once it is set up again');
  console.log(`${name}: the app noticed that its data was evicted ${ownFloorSurvives ? 'at once' : 'at the first contact with the server'}, and worked again after it was set up again`);
}

/** `backup` copies the app's data, and `restore` replaces the data by that copy. */
export async function runRestoreScenario({ backup, restore, ...platform }) {
  const { fixture, name } = platform;
  let report = await visit(platform, '/app.html?do=start', { first: true });
  assert.deepEqual([report.publication, report.queue], [5, waiting]);
  await backup();
  report = await visit(platform, '/app.html?do=work');
  assert.deepEqual([report.sent, report.publication, report.queue.length, fixture.deliveries.length], [1, 6, 3, 1], 'the app goes on after the backup');
  await restore();
  report = await visit(platform, '/app.html?do=open');
  assert.equal(report.device, 'known', 'the server recognises the device by its cookie');
  // Without a connection nothing can tell the older data from the current, because the device's own floor is as old. The app works on with it.
  assert.deepEqual(report.offline, { publication: 5, queue: waiting }, 'the restored data');
  assert.deepEqual(report.connected, noticed, 'the floor on the server reveals the older data at the first contact');
  assert.equal(report.sent, noticed.queue, 'the worker of the open app stops');
  assert.equal(fixture.deliveries.length, 1, 'nothing is sent from the older queue');
  report = await visit(platform, '/app.html?do=accept');
  const all = ['new-1', 'new-2', 'new-3', 'new-4', 'new-5', 'site-1', 'site-2'];
  assert.deepEqual([report.sent, report.queue], [7, all.map(site => `${site} succeeded`)], 'someone decided to go on with the older queue');
  const [first, ...later] = fixture.deliveries.map(({ key, site }) => `${key} ${site}`);
  assert.equal(new Set([first, ...later]).size, 7, 'seven inspections in eight deliveries');
  assert.ok(later.includes(first), 'what was sent before is repeated with its key, so that the server can recognise it');
  console.log(`${name}: the app went on with the restored data until the first contact with the server, sent nothing from it, and repeated a delivery only with its first key`);
}
