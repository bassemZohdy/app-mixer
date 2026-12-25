// Runs the storage-loss scenarios (storage-loss-scenario.mjs) in a small app that shows the page in a WKWebView, on an iOS Simulator (macOS with Xcode).
//   sh hosts/ios/build.sh <new folder>, then IOS_HOST_APP=<new folder>/Host.app node ios-storage-loss.mjs
// WebKit evicts by its own rules, on a disk that the app declares to be small. A simulator has no backup, so the check copies what a backup of a phone holds:
// the app's library without its caches, after it has seen that WebKit no longer excludes the site from backups.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStorageLossServer } from '../test/support/storage-loss-fixture.mjs';
import { bootSimulator, run } from './ios-simulator.mjs';
import { runEvictionScenario, runRestoreScenario, visit } from './storage-loss-scenario.mjs';

const app = process.env.IOS_HOST_APP,
  host = 'dev.appmixer.storagehost';
if (!app) throw Error('Set IOS_HOST_APP to the app that hosts/ios/build.sh has built');
const simulator = await bootSimulator();
const install = async () => {
  await simulator.command('uninstall', host).catch(() => {});
  await simulator.command('install', app);
};
const library = async () => join((await simulator.command('get_app_container', host, 'data')).trim(), 'Library');
/** The folders in which WebKit keeps the data of the sites on this host name. Each has a file with the site's name. */
const folders = async hostname => {
  const files = (await run('find', [await library(), '-type', 'f', '-name', 'origin'])).stdout.split('\n').filter(Boolean),
    named = await Promise.all(files.map(async file => (await readFile(file)).includes(hostname) && dirname(file)));
  return named.filter(Boolean);
};
/** Tells whether iOS leaves a folder out of a backup. */
const excluded = async folder => /excludeItem|MobileBackup/i.test((await run('xattr', [folder])).stdout);

const scenario = async (check, name, platform) => {
  const fixture = await startStorageLossServer({ dist: fileURLToPath(new URL('../dist/', import.meta.url)) }),
    launch = url => simulator.command(['launch', '--terminate-running-process'], host, '-url', url),
    common = {
      fixture,
      name,
      // After some boots on the CI machines the simulator opens nothing until it is booted again.
      open: async url => {
        try {
          await launch(url);
        } catch (error) {
          console.log(`restarting the simulator: ${String(error.stderr || error).trim()}`);
          await simulator.restart();
          await launch(url);
        }
      },
      close: () => simulator.command('terminate', host).catch(() => {})
    };
  try {
    await install();
    await check({ ...common, ...platform(common) });
  } catch (error) {
    console.log((await run('find', [await library(), '-maxdepth', '9'])).stdout.split('\n').slice(0, 200).join('\n'));
    throw error;
  } finally {
    fixture.server.closeAllConnections();
    fixture.server.close();
  }
};

const copy = await mkdtemp(join(tmpdir(), 'storage-loss-'));
try {
  await scenario(runEvictionScenario, 'WebKit on iOS', platform => ({
    ownFloorSurvives: false,
    // All sites together may store 40 MB in this app. Another site stores more after the app, so that WebKit deletes the data of the site that is not open.
    evict: async () => {
      assert.equal((await folders('127.0.0.1')).length, 1, 'the data of the app is there');
      await visit(platform, '/other.html?mb=60', { host: 'localhost' });
      console.log(`left of the app: ${JSON.stringify(await folders('127.0.0.1'))}, of the other site: ${(await folders('localhost')).length} folder`);
    }
  }));
  await scenario(runRestoreScenario, 'An app with a WKWebView on iOS', platform => ({
    // WebKit leaves a site out of backups for its first day. This makes the site two days old, and opens the app once more.
    backup: async () => {
      const [folder] = await folders('127.0.0.1'),
        file = join(folder, 'origin'),
        past = new Date(Date.now() - 2 * 86400000);
      console.log(`on its first day the site is ${(await excluded(folder)) ? 'left out of' : 'in'} a backup`);
      await utimes(file, past, past);
      console.log(`the site is now from ${(await stat(file)).birthtime.toISOString()}`);
      await visit(platform, '/app.html?do=look');
      assert.equal(await excluded(folder), false, 'an older site is in a backup');
      await run('ditto', [await library(), copy]);
      await rm(join(copy, 'Caches'), { recursive: true, force: true });
    },
    // As on a new phone: the app is installed, and gets the files that the backup has.
    restore: async () => {
      await install();
      await run('ditto', [copy, await library()]);
    }
  }));
} finally {
  await simulator.shutdown();
  await rm(copy, { recursive: true, force: true });
}
