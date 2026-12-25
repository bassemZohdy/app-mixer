// Runs the storage-loss scenarios (storage-loss-scenario.mjs) on an Android emulator reached through adb:
//   node android-storage-loss.mjs eviction   Chromium takes the app's databases away because the disk is nearly full, by its own rules
//   node android-storage-loss.mjs restore    Android backs up and restores a small app that shows the page in a WebView (hosts/android)
// Needs adb on the PATH and the built web package. `eviction` uses the browser ANDROID_BROWSER_PACKAGE, installed from ANDROID_BROWSER_APK if that is given,
// and fills the disk of the emulator for some minutes. `restore` needs the app that hosts/android/build.sh has built, in ANDROID_HOST_APK. It does not use the
// browser, because Android backs up only a few settings of Chrome. Both read the app's files, for which the image must allow `adb root`.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startStorageLossServer } from '../test/support/storage-loss-fixture.mjs';
import { adb, diagnostics, prepareBrowser } from './android-device.mjs';
import { selectBackupTransport, showHome, stopPlayServices, waitUntilStarted } from './android-system.mjs';
import { runEvictionScenario, runRestoreScenario, visit } from './storage-loss-scenario.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  MB = 1024 * 1024;

async function eviction(fixture) {
  const name = process.env.ANDROID_BROWSER_PACKAGE || 'org.chromium.chrome',
    browser = await prepareBrowser(name, process.env.ANDROID_BROWSER_APK),
    platform = { fixture, name: 'Chromium on Android', open: browser.open, close: browser.close, diagnostics },
    filler = '/data/local/tmp/storage-loss-filler';
  // What an app may still use, which is what Chromium looks at. `df` would add the space that is reserved for the system, because the check is root here.
  const disk = async () => {
    const [size, total, free] = (await adb('shell', 'stat', '-f', '-c', "'%S %b %a'", '/data')).trim().split(' ').map(Number);
    return { total: total * size, free: free * size };
  };
  const stored = async () => (await adb('shell', 'ls', `/data/data/${name}/app_chrome/Default/IndexedDB`)).split(/\s+/).filter(Boolean);
  // Chromium wants to keep a tenth of the disk free, but at most 2 GB. Five minutes after a page has first used storage, and then every half an hour, it
  // deletes the data of the sites that were not used for longest, until they make up for what is missing. It deletes nothing if all sites together use less
  // than half of that. So another site stores 100 MB after the app, and the disk is filled until 90 MB are missing.
  const evict = async () => {
    await visit(platform, '/other.html?mb=100', { host: 'localhost' });
    assert.ok(
      (await stored()).some(site => site.includes(`127.0.0.1_${fixture.port}`)),
      'the data of the app is there'
    );
    const fill = async () => {
      await adb('shell', 'rm', '-f', filler);
      const { total, free } = await disk(),
        kept = Math.min(2048 * MB, total / 10) - 90 * MB;
      await adb('shell', 'fallocate', '-l', String(Math.floor(free - kept)), filler);
      console.log(`disk of ${Math.round(total / MB)} MB, filled from ${Math.round(free / MB)} to ${Math.round((await disk()).free / MB)} MB free for apps`);
    };
    await fill();
    const started = Date.now();
    await visit(platform, '/other.html', { host: 'localhost', keepOpen: true });
    for (;;) {
      const sites = await stored(),
        minutes = (Date.now() - started) / 60000;
      if (!sites.some(site => site.includes(`127.0.0.1_${fixture.port}`))) {
        console.log(`evicted after ${minutes.toFixed(1)} minutes; left: ${sites.join(' ') || 'nothing'}`);
        break;
      }
      if (minutes > 8) throw Error(`Nothing was evicted in ${minutes.toFixed(1)} minutes: ${sites.join(' ')}, ${JSON.stringify(await disk())}`);
      await pause(5000);
    }
    await browser.close();
    await adb('shell', 'rm', '-f', filler);
  };
  try {
    await runEvictionScenario({ ...platform, ownFloorSurvives: true, evict });
  } finally {
    await adb('shell', 'rm', '-f', filler).catch(() => {});
    await browser.finish();
  }
}

async function restore(fixture) {
  const host = 'dev.appmixer.storagehost',
    apk = process.env.ANDROID_HOST_APK;
  if (!apk) throw Error('Set ANDROID_HOST_APK to the app that hosts/android/build.sh has built');
  await waitUntilStarted(adb);
  await stopPlayServices(adb);
  // The home screen uses Play services too, so Android may have ended it with them.
  await showHome(adb);
  await adb('uninstall', host).catch(() => {});
  await adb('install', apk);
  console.log('WebView', ((await adb('shell', 'dumpsys', 'webviewupdate')).match(/Current WebView package.*/) ?? ['unknown'])[0]);
  // Android's own transport for tests keeps the backups on the device. These are the commands with which its documentation tests a backup.
  await adb('shell', 'bmgr', 'enable', 'true');
  await selectBackupTransport(adb, 'com.android.localtransport/.LocalTransport');
  await adb('shell', "settings put secure backup_local_transport_parameters 'is_encrypted=true'");
  const running = async () => (await adb('shell', `pidof ${host} || true`)).trim();
  /** Why Android says that the app has ended the last time. */
  const ended = async () =>
    (await adb('shell', 'dumpsys', 'activity', 'exit-info', host))
      .split(/ApplicationExitInfo #1:/)[0]
      .replace(/\s+/g, ' ')
      .slice(0, 700);
  /** What is on the screen, how important the app is to Android, and what the system has said about both. */
  const foreground = async () => {
    const look = (command, pattern, last = 40) =>
      adb('shell', command).then(
        text =>
          `--- ${command}\n${text
            .split('\n')
            .filter(line => pattern.test(line))
            .slice(-last)
            .map(line => line.trim().slice(0, 300))
            .join('\n')}`,
        error => `--- ${command}: ${error.message}`
      );
    return (
      await Promise.all([
        look('dumpsys window', /mCurrentFocus|mFocusedApp|mAwake|isKeyguardShowing/),
        look('dumpsys activity activities', /ResumedActivity|mLastPausedActivity|\* Hist|state=|mSleeping/),
        look(`dumpsys activity processes ${host}`, /\*APP\*|oom|curAdj|setAdj|ProcState|cached=|adjType/i),
        look('ps -A -o PID,STAT,ETIME,NAME', /launcher|systemui|storagehost/),
        look('logcat -d -b events,system,crash -t 20000', /\bam_(anr|crash|kill|proc_died|proc_start)|wm_|ANR in|Displayed|timed? ?out|has died|Killing|FATAL/i, 120)
      ])
    ).join('\n');
  };
  /** The cookies that the WebView has written to the disk. */
  const stored = async () => {
    const folder = await mkdtemp(join(tmpdir(), 'storage-loss-'));
    try {
      await adb('pull', `/data/data/${host}/app_webview/Default/Cookies`, join(folder, 'cookies'));
      const db = new DatabaseSync(join(folder, 'cookies'), { readOnly: true });
      const rows = db.prepare('SELECT name, substr(value, 1, 8) AS value FROM cookies').all();
      db.close();
      return rows.map(({ name, value }) => `${name}=${value}...`).join(' ') || 'none';
    } catch (error) {
      return `unknown (${error.message.trim()})`;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
  await runRestoreScenario({
    fixture,
    name: 'An app with a WebView on Android',
    diagnostics,
    open: url => adb('shell', `am start -S -n ${host}/.Host -d '${url}'`),
    // The app goes to the background and ends there. Android does not back up an app that was stopped by force.
    close: async () => {
      const open = await running(),
        before = `${open ? 'open' : 'no longer running'}, cookies on the disk: ${await stored()}`;
      if (!open) console.log('the app has ended by itself:', await ended());
      await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
      for (const deadline = Date.now() + 60000; ;) {
        await pause(1000);
        await adb('shell', 'am', 'kill', host);
        if (!(await running())) break;
        if (Date.now() > deadline) throw Error(`The app does not end in the background\n${await foreground()}`);
      }
      console.log(`the app was ${before}; after it went to the background: ${await stored()}`);
    },
    backup: async () => {
      const result = await adb('shell', 'bmgr', 'backupnow', host);
      assert.ok(result.includes(`Package ${host} with result: Success`), result);
    },
    // As on a new phone: Android puts the data back when the app is installed.
    restore: async () => {
      await adb('uninstall', host);
      await adb('install', apk);
    }
  });
  await adb('uninstall', host);
}

const checks = { eviction, restore },
  check = checks[process.argv[2]];
if (!check) throw Error(`Name a check: ${Object.keys(checks).join(' or ')}`);
const fixture = await startStorageLossServer({ dist: fileURLToPath(new URL('../dist/', import.meta.url)) });
try {
  await adb('wait-for-device');
  // This starts adb on the device again, which forgets its forwarded ports.
  await adb('root');
  for (const deadline = Date.now() + 60000; (await adb('shell', 'id', '-u').catch(() => '')).trim() !== '0';) {
    if (Date.now() > deadline) throw Error('This image does not allow adb root');
    await pause(1000);
  }
  await adb('reverse', `tcp:${fixture.port}`, `tcp:${fixture.port}`);
  await check(fixture);
} catch (error) {
  console.log(await diagnostics().catch(String));
  throw error;
} finally {
  fixture.server.closeAllConnections();
  fixture.server.close();
}
