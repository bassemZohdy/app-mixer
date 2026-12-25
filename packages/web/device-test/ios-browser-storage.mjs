// Runs the offline provisioning scenario (browser-storage-scenario.mjs) in Safari on an iOS Simulator (macOS with
// Xcode). The platform clears the browser's data by erasing the simulator, the strongest form of what a user's "Clear
// History and Website Data" does. ios-storage-loss.mjs covers eviction, and backup and restore.
import { fileURLToPath } from 'node:url';
import { createGrant, startProvisioningServer } from '../test/support/provisioning-fixture.mjs';
import { runBrowserStorageScenario } from './browser-storage-scenario.mjs';
import { bootSimulator } from './ios-simulator.mjs';

const { keys, carried } = createGrant(),
  fixture = await startProvisioningServer({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), keys, carried });
let simulator;
try {
  simulator = await bootSimulator();
  await runBrowserStorageScenario({
    fixture,
    url: `http://127.0.0.1:${fixture.port}/app.html`,
    name: 'Safari on iOS',
    allowUnsupported: process.env.ALLOW_UNSUPPORTED === '1',
    open: url => simulator.command('openurl', url),
    // After some boots on the CI machines every openurl times out (NSPOSIXErrorDomain 60) until the simulator is booted again.
    openTimedOut: error => /NSPOSIXErrorDomain, code=60\b/.test(String(error?.stderr)),
    restart: simulator.restart,
    kill: () => simulator.command('terminate', 'com.apple.mobilesafari').catch(() => {}),
    clearData: simulator.erase
  });
} finally {
  fixture.server.close();
  await simulator?.shutdown();
}
