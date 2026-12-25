import test from 'node:test';
import assert from 'node:assert/strict';
import { selectBackupTransport, stopPlayServices, waitUntilStarted } from '../device-test/android-system.mjs';

/** A stand-in for adb and a phone on which a process of Play services appears just after they were turned off, and is ended by `stopsAt` attempts to stop it. */
const phone = ({ stopsAt = 1, installed = true } = {}) => {
  const commands = [];
  let running = true,
    stops = 0;
  const adb = async (...args) => {
    const line = args.join(' ');
    commands.push(line);
    if (/pm list packages/.test(line)) return `package:com.google.android.gms.location.history\n${installed ? 'package:com.google.android.gms\n' : ''}`;
    if (/pm disable-user --user 0 com\.google\.android\.gms$/.test(line)) return 'Package com.google.android.gms new state: disabled-user\n';
    if (/am force-stop com\.google\.android\.gms$/.test(line)) running = ++stops < stopsAt;
    if (/pidof/.test(line)) return running ? '1234\n' : '\n';
    if (/ps -A/.test(line)) return '1234 353 S 00:07 com.google.android.gms.persistent\n';
    return '';
  };
  return { adb, commands };
};

test('FIX-080 a process of Play services that starts while they are turned off is stopped too', async () => {
  for (const stopsAt of [1, 3]) {
    const { adb, commands } = phone({ stopsAt });
    await stopPlayServices(adb, { limitMs: 1000, pauseMs: 1 });
    assert.equal(commands.filter(line => /force-stop/.test(line)).length, stopsAt);
    assert.ok(commands.findIndex(line => /disable-user/.test(line)) < commands.findIndex(line => /force-stop/.test(line)), 'turned off first, so that they do not start again');
  }
});

test('FIX-080 Play services that do not end are named, and a phone without them is left alone', async () => {
  await assert.rejects(stopPlayServices(phone({ stopsAt: Infinity }).adb, { limitMs: 20, pauseMs: 1 }), /do not end:\n1234 353 S 00:07 com\.google\.android\.gms\.persistent/);
  const { adb, commands } = phone({ installed: false });
  await stopPlayServices(adb);
  assert.equal(commands.length, 1);
});

test('FIX-081 a check waits until the home screen has replaced the placeholder of a booting Android', async () => {
  const launcher = 'com.google.android.apps.nexuslauncher',
    // The placeholder, then the home screen that is not there yet, then a dialog in front of it, then the home screen.
    states = [
      ['com.android.settings/.FallbackHome', 'com.android.settings/com.android.settings.FallbackHome'],
      [`${launcher}/.NexusLauncherActivity`, 'com.android.settings/com.android.settings.FallbackHome'],
      [`${launcher}/.NexusLauncherActivity`, `Application Not Responding: ${launcher}`],
      [`${launcher}/.NexusLauncherActivity`, `${launcher}/${launcher}.NexusLauncherActivity`]
    ],
    android = last => {
      let state = -1;
      return async (...args) => {
        const line = args.join(' ');
        if (/resolve-activity/.test(line)) return `priority=0 preferredOrder=0 match=0x108000\n${states[(state = Math.min(state + 1, last))][0]}\n`;
        if (/dumpsys window/.test(line)) return `  mCurrentFocus=Window{a1b2c3 u0 ${states[state][1]}}\n`;
        if (/KEYCODE_HOME|wait-for-broadcast-idle/.test(line)) return '';
        throw Error('unexpected: ' + line);
      };
    };
  await waitUntilStarted(android(3), { limitMs: 1000, pauseMs: 1 });
  for (const last of [0, 1, 2]) await assert.rejects(waitUntilStarted(android(last), { limitMs: 20, pauseMs: 1 }), /The home screen does not appear: not shown, home is com\./);
});

test('FIX-081 the backup transport is selected as soon as Android has registered it', async () => {
  let attempts = 0;
  const adb = async (...args) => {
    assert.equal(args.join(' '), 'shell bmgr transport some/.Transport');
    return ++attempts < 3 ? "Unknown transport 'some/.Transport' specified; no changes made.\n" : 'Selected transport some/.Transport (formerly other)\n';
  };
  await selectBackupTransport(adb, 'some/.Transport', { limitMs: 1000, pauseMs: 1 });
  assert.equal(attempts, 3);
  attempts = -Infinity;
  await assert.rejects(selectBackupTransport(adb, 'some/.Transport', { limitMs: 20, pauseMs: 1 }), /cannot be selected: Unknown transport/);
});
