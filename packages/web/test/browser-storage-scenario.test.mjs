// The phone storage scenario (device-test/browser-storage-scenario.mjs) runs on real platforms in CI. Here a stand-in for the browser checks how it opens
// pages when the platform's open command gives up, as `xcrun simctl openurl` does every time after some boots, until the simulator is restarted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runBrowserStorageScenario } from '../device-test/browser-storage-scenario.mjs';
import { startProvisioningServer } from './support/provisioning-fixture.mjs';

/** Runs the scenario; `opening(attempt, load)` stands for the open command, and `load()` for the browser loading what it was asked to open. */
const scenario = async (opening, options) => {
  const fixture = await startProvisioningServer({ dist: '', keys: {}, carried: '' }),
    url = `http://127.0.0.1:${fixture.port}/app.html`,
    opened = [];
  let stored = false;
  const load = async address => {
    assert.equal((await fetch(address)).status, 200);
    if (address !== url) return;
    stored ||= fixture.withGrant;
    const report = stored ? { tampered: 'Invalid offline provisioning', principal: 'field-worker', version: 5, queued: ['site-1', 'site-2'], requests: 0 } : { fatal: 'no provisioned state' };
    await fetch(new URL('/result', url), { method: 'POST', body: JSON.stringify(report) });
  };
  const run = runBrowserStorageScenario({
    fixture,
    url,
    name: 'A stand-in browser',
    open: address => {
      opened.push(address === url ? 'page' : 'blank');
      return opening(opened.length, () => load(address));
    },
    openTimedOut: error => error.message === 'timed out',
    kill: async () => {},
    clearData: async () => {
      stored = false;
    },
    settleMs: 50,
    ...options
  });
  const [result] = await Promise.allSettled([run]);
  fixture.server.closeAllConnections();
  await new Promise(resolve => fixture.server.close(resolve));
  return { result: result.value ?? result.reason.message, opened: opened.join(' ') };
};

// Two copies of the page would write to the browser's storage at the same time, and one of them would report a conflict.
test('FIX-057 the phone storage scenario opens a blank page until the browser asks for it, and its own page once', async () => {
  const opening = async (attempt, load) => {
    if (attempt === 1 || attempt === 2 || attempt === 5) throw Error('timed out');
    await load();
  };
  assert.deepEqual(await scenario(opening), { result: 'passed', opened: 'blank blank blank page blank blank page blank page blank page' });
});

test('FIX-057 a device on which the open command gives up is restarted until the browser answers', async () => {
  let restarts = 0;
  const opening = async (_attempt, load) => {
    if (restarts < 2) throw Error('timed out');
    await load();
  };
  const restart = async () => {
    restarts++;
  };
  assert.deepEqual(await scenario(opening, { restart, openLimitMs: 5000 }), { result: 'passed', opened: 'blank blank blank page blank page blank page blank page' });
  assert.equal(restarts, 2);
});

test('FIX-057 a device that gets stuck after the blank page is restarted, and its page opened again, until the time is up', async () => {
  let restarts = 0;
  const restart = async () => {
      restarts++;
    },
    stuckFor = times => async (attempt, load) => {
      if (attempt % 2 === 0 && restarts < times) throw Error('timed out');
      await load();
    };
  assert.deepEqual(await scenario(stuckFor(2), { restart, openLimitMs: 5000, reportLimitMs: 300 }), {
    result: 'passed',
    opened: 'blank page blank page blank page blank page blank page blank page'
  });
  assert.equal(restarts, 2);
  restarts = 0;
  assert.match((await scenario(stuckFor(Infinity), { restart, openLimitMs: 500, reportLimitMs: 300 })).result, /did not ask for the page and did not report within 0.3 s/);
  assert.equal(restarts, 1);
});

test('FIX-057 a page that the browser opens after the open command gave up is not opened again', async () => {
  const opening = async (attempt, load) => {
    if (attempt > 2) return load();
    setTimeout(load, 100);
    throw Error('timed out');
  };
  assert.deepEqual(await scenario(opening, { settleMs: 1000 }), { result: 'passed', opened: 'blank page blank page blank page blank page' });
});

test('FIX-057 a browser that never opens a page, and any other failure to open one, are reported', async () => {
  const failing = message => async () => {
    throw Error(message);
  };
  const silent = await scenario(failing('timed out'), { openLimitMs: 300 });
  assert.match(silent.result, /^first start with the grant: A stand-in browser did not open a page within \d+ s$/);
  assert.match(silent.opened, /^blank( blank)+$/);
  assert.deepEqual(await scenario(failing('Invalid device')), { result: 'Invalid device', opened: 'blank' });
  // The browser answers with the blank page and then never opens the scenario's page.
  const stuck = await scenario(
    async (attempt, load) => {
      if (attempt === 1) return load();
      throw Error('timed out');
    },
    { reportLimitMs: 300 }
  );
  assert.deepEqual(stuck, { result: 'first start with the grant: A stand-in browser did not ask for the page and did not report within 0.3 s\n', opened: 'blank page' });
});

test('FIX-057 a platform whose open command does not give up opens only the page', async () => {
  assert.deepEqual(await scenario((_attempt, load) => load(), { openTimedOut: undefined }), { result: 'passed', opened: 'page page page page' });
});
