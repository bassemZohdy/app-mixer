import assert from 'node:assert/strict';

const services = 'com.google.android.gms';

/**
 * Turns Google Play services off. A new emulator restarts them after some minutes, and Android then ends every app that uses something of theirs, such as the
 * fonts that a WebView asks for ("depends on provider com.google.android.gms/.fonts.provider.FontsProvider in dying proc"). The checks do not need them.
 * Android ends their processes when it turns them off, but one that is just starting then can stay, as after a boot. So they are stopped until none is left.
 * @param {(...args:string[])=>Promise<string>} adb
 */
export async function stopPlayServices(adb, { limitMs = 30000, pauseMs = 1000 } = {}) {
  if (!(await adb('shell', 'pm', 'list', 'packages', services)).split(/\s+/).includes(`package:${services}`)) return;
  assert.match(await adb('shell', 'pm', 'disable-user', '--user', '0', services), /new state: disabled-user/);
  for (const deadline = Date.now() + limitMs; ;) {
    await adb('shell', 'am', 'force-stop', services);
    await new Promise(resolve => setTimeout(resolve, pauseMs));
    if (!(await adb('shell', `pidof ${services} ${services}.persistent || true`)).trim()) break;
    if (Date.now() > deadline) throw Error(`Google Play services do not end:\n${await adb('shell', `ps -A -o PID,PPID,STAT,ETIME,NAME | grep ${services} || true`)}`);
  }
  console.log('Google Play services are off');
}
