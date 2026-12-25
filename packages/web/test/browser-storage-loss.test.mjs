// The storage-loss scenario (../device-test/storage-loss-scenario.mjs) in a desktop browser. Here the test deletes the data that a browser evicts, and puts an
// older copy of the browser's profile back. Phones do both by themselves in the workflows web-android.yml and web-ios.yml.
// Opt-in: APP_MIXER_TEST_BROWSER=1 with headless Chrome or Edge (CHROME_BIN, or found in the usual install location).
import test from 'node:test';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runEvictionScenario, runRestoreScenario } from '../device-test/storage-loss-scenario.mjs';
import { startStorageLossServer } from './support/storage-loss-fixture.mjs';

const browserBinary =
  process.env.CHROME_BIN ||
  [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].find(path => existsSync(path));
const options = {
  skip: process.env.APP_MIXER_TEST_BROWSER !== '1' ? 'set APP_MIXER_TEST_BROWSER=1 to run in a real browser' : browserBinary ? false : 'no Chrome or Edge found; set CHROME_BIN',
  timeout: 300000
};

const inBrowser = async run => {
  const dir = await mkdtemp(join(tmpdir(), 'browser-storage-loss-')),
    profile = join(dir, 'profile'),
    fixture = await startStorageLossServer({ dist: fileURLToPath(new URL('../dist/', import.meta.url)) });
  const remove = path => rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const args = ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--user-data-dir=' + profile, '--dump-dom'];
  try {
    await run({
      dir,
      profile,
      remove,
      platform: {
        fixture,
        name: 'A desktop browser',
        // The browser ends by itself once it has printed the page.
        open: url => new Promise((resolve, reject) => execFile(browserBinary, [...args, url], { timeout: 90000, maxBuffer: 4 * 1024 * 1024 }, error => (error ? reject(error) : resolve()))),
        close: async () => {},
        settleMs: 0,
        firstSettleMs: 0
      }
    });
  } finally {
    fixture.server.closeAllConnections();
    fixture.server.close();
    await remove(dir);
  }
};

test('an offline app notices at once that a browser evicted its databases', options, () =>
  inBrowser(({ profile, remove, platform }) => runEvictionScenario({ ...platform, ownFloorSurvives: true, evict: () => remove(join(profile, 'Default', 'IndexedDB')) }))
);

test('an offline app notices at the first contact with its server that a browser evicted localStorage too', options, () =>
  inBrowser(({ profile, remove, platform }) => {
    const evict = async () => {
      const files = (await readdir(join(profile, 'Default'))).filter(name => /^(IndexedDB|WebStorage|Local ?Storage|Session ?Storage)/.test(name));
      await Promise.all(files.map(name => remove(join(profile, 'Default', name))));
    };
    return runEvictionScenario({ ...platform, ownFloorSurvives: false, evict });
  })
);

test('an offline app sends nothing from an older queue that came back from a backup', options, () =>
  inBrowser(({ dir, profile, remove, platform }) =>
    runRestoreScenario({
      ...platform,
      backup: () => cp(profile, join(dir, 'backup'), { recursive: true }),
      restore: async () => {
        await remove(profile);
        await cp(join(dir, 'backup'), profile, { recursive: true });
      }
    })
  )
);
