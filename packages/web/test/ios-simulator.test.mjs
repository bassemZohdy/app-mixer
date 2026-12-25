import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { bootSimulator } from '../device-test/ios-simulator.mjs';

test('FIX-078 a simulator gets no command for a while after each boot', { skip: process.platform === 'win32' ? 'the stand-in for xcrun is a shell script' : false }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'app-mixer-xcrun-')),
    log = join(folder, 'log'),
    path = process.env.PATH;
  t.after(async () => {
    process.env.PATH = path;
    await rm(folder, { recursive: true, force: true });
  });
  const devices = { devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [{ name: 'iPhone 17', udid: 'DEVICE' }] } };
  await writeFile(join(folder, 'devices.json'), JSON.stringify(devices));
  await writeFile(join(folder, 'xcrun'), `#!/bin/sh\necho "$*" >> '${log}'\nif [ "$2" = list ]; then cat '${join(folder, 'devices.json')}'; fi\n`);
  await chmod(join(folder, 'xcrun'), 0o755);
  process.env.PATH = folder + delimiter + path;
  /** Runs something that boots the simulator, and returns how long it took after the boot was complete. */
  const settled = async action => {
    const running = action();
    let booted;
    const watch = setInterval(async () => {
      const last = (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').at(-1);
      if (/bootstatus/.test(last)) booted ??= Date.now();
    }, 5);
    const result = await running;
    clearInterval(watch);
    assert.ok(booted, 'the simulator should have booted');
    return { result, ms: Date.now() - booted };
  };
  const { result: simulator, ms } = await settled(() => bootSimulator({ settleMs: 400 }));
  assert.ok(ms >= 300, `${ms} ms after the first boot`);
  for (const again of [simulator.restart, simulator.erase]) {
    await writeFile(log, '');
    const { ms } = await settled(again);
    assert.ok(ms >= 300, `${ms} ms after the next boot`);
  }
  await simulator.command('openurl', 'http://127.0.0.1/');
  assert.match(await readFile(log, 'utf8'), /shutdown DEVICE\nsimctl erase DEVICE\nsimctl boot DEVICE\nsimctl bootstatus DEVICE -b\nsimctl openurl DEVICE http:\/\/127\.0\.0\.1\/\n$/);
});
