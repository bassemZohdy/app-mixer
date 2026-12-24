// The phone storage scenario (device-test/browser-storage-scenario.mjs) runs on real platforms in CI. Here a stand-in for the browser checks how it opens
// the page when the platform's open command gives up, which `xcrun simctl openurl` does on a busy machine while Safari is still starting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runBrowserStorageScenario } from '../device-test/browser-storage-scenario.mjs';
import { startProvisioningServer } from './support/provisioning-fixture.mjs';

/** Runs the scenario; `opening(attempt, page)` stands for the open command, and `page()` for the browser loading the page and reporting. */
const scenario = async (opening, settleMs) => {
  const fixture = await startProvisioningServer({ dist: '', keys: {}, carried: '' }),
    url = `http://127.0.0.1:${fixture.port}/app.html`;
  let stored = false,
    opens = 0;
  const page = async () => {
    await (await fetch(url)).text();
    stored ||= fixture.withGrant;
    const report = stored ? { tampered: 'Invalid offline provisioning', principal: 'field-worker', version: 5, queued: ['site-1', 'site-2'], requests: 0 } : { fatal: 'no provisioned state' };
    await fetch(new URL('/result', url), { method: 'POST', body: JSON.stringify(report) });
  };
  const run = runBrowserStorageScenario({
    fixture,
    url,
    name: 'A stand-in browser',
    open: () => opening(++opens, page),
    openTimedOut: error => error.message === 'timed out',
    kill: async () => {},
    clearData: async () => {
      stored = false;
    },
    settleMs
  });
  const [result] = await Promise.allSettled([run]);
  fixture.server.closeAllConnections();
  await new Promise(resolve => fixture.server.close(resolve));
  return { result: result.value ?? result.reason.message, opens };
};

test('FIX-057 the phone storage scenario opens the page again when the open command gives up', async () => {
  const opening = async (attempt, page) => {
    if (attempt === 1 || attempt === 2 || attempt === 4) throw Error('timed out');
    await page();
  };
  assert.deepEqual(await scenario(opening, 50), { result: 'passed', opens: 4 + 3 });
});

test('FIX-057 a page that the browser opens after all is not opened twice', async () => {
  const opening = async (attempt, page) => {
    if (attempt !== 1) return page();
    setTimeout(page, 200);
    throw Error('timed out');
  };
  assert.deepEqual(await scenario(opening, 5000), { result: 'passed', opens: 4 });
});

test('FIX-057 the third timeout in a row and any other failure to open are reported', async () => {
  const failing = message => async () => {
    throw Error(message);
  };
  assert.deepEqual(await scenario(failing('timed out'), 50), { result: 'timed out', opens: 3 });
  assert.deepEqual(await scenario(failing('Invalid device'), 50), { result: 'Invalid device', opens: 1 });
});
