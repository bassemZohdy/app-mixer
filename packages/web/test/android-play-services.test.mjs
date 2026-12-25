import test from 'node:test';
import assert from 'node:assert/strict';
import { stopPlayServices } from '../device-test/android-play-services.mjs';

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
