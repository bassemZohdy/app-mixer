// The offline provisioning scenario for a browser on a phone, shared by the Android (adb) and iOS (simctl) runs.
// A platform supplies how to open the page, kill the browser and clear its data. The page verifies a signed grant with
// WebCrypto, seeds the encrypted cache and queue, and must still have both after the browser is killed. After the
// platform clears the browser's data the app must report that its state is gone, and it must recover when
// provisioned again. Offline provisioning needs WebCrypto Ed25519; with allowUnsupported a browser without it passes
// by reporting that clearly. A platform whose open command can give up recognizes that failure with openTimedOut; each
// visit then starts by opening a blank page until the browser asks for it, and restarts the device if it must.
import assert from 'node:assert/strict';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const until = async (condition, ms) => {
  for (const deadline = Date.now() + ms; !condition() && Date.now() < deadline;) await pause(100);
  return condition();
};

/** @param {{fixture:any,url:string,open:(url:string)=>Promise<unknown>,openTimedOut?:(error:any)=>boolean,restart?:()=>Promise<unknown>,openLimitMs?:number,kill:()=>Promise<unknown>,clearData:()=>Promise<void>,diagnostics?:()=>Promise<string>,name:string,allowUnsupported?:boolean,settleMs?:number,reportLimitMs?:number}} platform */
export async function runBrowserStorageScenario({
  fixture,
  url,
  open,
  openTimedOut,
  restart,
  openLimitMs = 1200000,
  kill,
  clearData,
  diagnostics,
  name,
  allowUnsupported = false,
  settleMs = 10000,
  reportLimitMs = 120000
}) {
  /** Opens an address and tells whether the command gave up. The browser may still open the page later. */
  const gaveUp = async address => {
    try {
      await open(address);
      return false;
    } catch (error) {
      if (!openTimedOut?.(error)) throw error;
      return true;
    }
  };
  // Only the blank page may be opened again and again: two copies of the scenario's page would write to the browser's storage at the same time.
  const startBrowser = async label => {
    const started = Date.now(),
      { blanks } = fixture;
    for (let attempt = 1; ; attempt++) {
      const timedOut = await gaveUp(new URL('/blank.html', url).href),
        answered = await until(() => fixture.blanks > blanks, settleMs),
        seconds = Math.round((Date.now() - started) / 1000);
      if (timedOut || !answered)
        console.log(`${label}: attempt ${attempt} to open a blank page ${timedOut ? 'timed out' : 'returned'}, and the browser ${answered ? 'asked' : 'had not asked'} for it after ${seconds} s`);
      if (answered) {
        // Blank pages from earlier attempts may still arrive; the scenario's page comes after them.
        if (attempt > 1) await pause(settleMs);
        return;
      }
      if (Date.now() - started >= openLimitMs) throw Error(`${label}: ${name} did not open a page within ${seconds} s`);
      // A device that answers slowly is worth waiting for. One on which the command gives up keeps doing so until it is restarted; its storage survives that.
      if (timedOut && restart) {
        console.log(`${label}: restarting the device`);
        await restart();
      }
    }
  };
  const visit = async label => {
    for (const started = Date.now(); ;) {
      if (openTimedOut) await startBrowser(label);
      fixture.report = undefined;
      const { starts } = fixture,
        timedOut = await gaveUp(url);
      if (timedOut) console.log(`${label}: the command to open the page timed out; waiting for the page`);
      if (await until(() => fixture.report !== undefined, reportLimitMs)) break;
      const asked = fixture.starts > starts;
      // A device can also get stuck after the blank page. A page that the browser has not asked for has stored nothing, and the restart ends the command that
      // gave up, so the page may be opened again.
      if (!timedOut || asked || !restart || Date.now() - started >= openLimitMs)
        throw Error(
          `${label}: ${name} ${asked ? 'opened the page but' : 'did not ask for the page and'} did not report within ${reportLimitMs / 1000} s\n${(await diagnostics?.().catch(() => '')) ?? ''}`
        );
      console.log(`${label}: the browser did not ask for the page; restarting the device`);
      await restart();
    }
    console.log(label, JSON.stringify(fixture.report));
    return fixture.report;
  };
  let report = await visit('first start with the grant');
  if (allowUnsupported && /requires WebCrypto Ed25519/.test(report.fatal ?? '')) {
    console.log('This browser has no WebCrypto Ed25519 and says so; nothing was stored.');
    return 'unsupported';
  }
  assert.equal(report.fatal, undefined, report.fatal);
  assert.equal(report.tampered, 'Invalid offline provisioning', 'the device rejects an altered grant');
  assert.deepEqual([report.principal, report.version, report.queued, report.requests], ['field-worker', 5, ['site-1', 'site-2'], 0], JSON.stringify(report));

  // Browsers commit localStorage a few seconds after a write, so a kill right after the first start can lose the page's
  // own marker (seen in Chrome on Android: the app then reports no provisioned state). Let the writes settle, as they do
  // in any session that lasts more than a moment.
  await pause(settleMs);
  await kill();
  fixture.withGrant = false;
  report = await visit('after the browser was killed, without the grant');
  assert.equal(report.fatal, undefined, report.fatal);
  assert.deepEqual([report.version, report.queued, report.requests], [5, ['site-1', 'site-2'], 0], JSON.stringify(report));

  // The platform clears the browser's data: nothing may be served from storage that is gone.
  await clearData();
  report = await visit('after the platform cleared the browser data, without the grant');
  assert.notEqual(report.fatal, undefined, 'the app reports that its provisioned state is gone');
  assert.equal(report.queued, undefined, 'no queue is served from cleared storage');

  fixture.withGrant = true;
  report = await visit('re-provisioned with the grant');
  assert.equal(report.fatal, undefined, report.fatal);
  assert.deepEqual([report.principal, report.version, report.queued], ['field-worker', 5, ['site-1', 'site-2']], JSON.stringify(report));
  console.log(
    `${name} kept the encrypted queue and publication across a kill, reported cleared storage and recovered when re-provisioned; modules served: ` + [...new Set(fixture.modules)].join(', ')
  );
  return 'passed';
}
