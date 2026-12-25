// How the storage checks reach a browser on an Android emulator or device: through adb, which must be on the PATH.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** Runs adb and returns what it prints. The device's shell reads the words after `shell` as one command, so an address needs quotes in it. */
export const adb = async (...args) => (await run('adb', args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 })).stdout;

/** The last messages of browsers and of crashed apps, and what the system said about the app of hosts/android. */
export const diagnostics = async () =>
  (await adb('logcat', '-d', '-t', '20000'))
    .split('\n')
    .filter(line => /chromium|Console|AndroidRuntime|BackupManagerService|RestoreEngine|storagehost/i.test(line))
    .slice(-80)
    .join('\n');

/**
 * Makes a Chromium-based browser ready for a check: installs it from `apk` if that is given, deletes its data, and skips its first-run screens, which works
 * on the debuggable images of the emulator.
 */
export async function prepareBrowser(browser, apk) {
  if (apk) await adb('install', '-r', '-g', apk);
  console.log('browser', browser, ((await adb('shell', 'dumpsys', 'package', browser)).match(/versionName=\S+/) ?? ['unknown version'])[0]);
  const flags = '/data/local/tmp/chrome-command-line',
    close = () => adb('shell', 'am', 'force-stop', browser),
    clear = async () => {
      await adb('shell', 'pm', 'clear', browser);
      await adb('shell', `echo 'chrome --disable-fre --no-first-run --no-default-browser-check' > ${flags}`);
    };
  await clear();
  await adb('shell', 'am', 'set-debug-app', '--persistent', browser);
  return {
    clear,
    close,
    open: url => adb('shell', `am start -a android.intent.action.VIEW -d '${url}' -p ${browser}`),
    finish: async () => {
      await close().catch(() => {});
      await adb('shell', 'rm', '-f', flags).catch(() => {});
    }
  };
}
