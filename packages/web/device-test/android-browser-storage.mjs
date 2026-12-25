// Runs the offline provisioning scenario (browser-storage-scenario.mjs) in a browser on an Android emulator or device
// reached through adb. Android clears the browser's data with `pm clear`, what a user or the system's storage
// management does. android-storage-loss.mjs covers eviction, and backup and restore.
// Needs adb on the PATH, the built web package and a Chromium-based browser on the device: Chrome from a google_apis system
// image by default, or ANDROID_BROWSER_PACKAGE (with ANDROID_BROWSER_APK to install it). ALLOW_UNSUPPORTED=1 lets a
// browser without WebCrypto Ed25519 pass by reporting that clearly.
import { fileURLToPath } from 'node:url';
import { createGrant, startProvisioningServer } from '../test/support/provisioning-fixture.mjs';
import { adb, diagnostics, prepareBrowser } from './android-device.mjs';
import { runBrowserStorageScenario } from './browser-storage-scenario.mjs';

const { keys, carried } = createGrant(),
  fixture = await startProvisioningServer({ dist: fileURLToPath(new URL('../dist/', import.meta.url)), keys, carried });
let browser;
try {
  await adb('wait-for-device');
  await adb('reverse', `tcp:${fixture.port}`, `tcp:${fixture.port}`);
  browser = await prepareBrowser(process.env.ANDROID_BROWSER_PACKAGE || 'com.android.chrome', process.env.ANDROID_BROWSER_APK);
  await runBrowserStorageScenario({
    fixture,
    url: `http://127.0.0.1:${fixture.port}/app.html`,
    name: 'Chrome on Android',
    allowUnsupported: process.env.ALLOW_UNSUPPORTED === '1',
    open: browser.open,
    kill: browser.close,
    clearData: browser.clear,
    diagnostics
  });
} finally {
  fixture.server.close();
  await browser?.finish();
}
