// Brings an Android emulator that has just booted into a state in which a check can rely on it. `adb` runs adb and returns what it prints.
import assert from 'node:assert/strict';

const services = 'com.google.android.gms',
  pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Repeats `attempt` until it returns something that `pattern` matches. */
async function until(attempt, pattern, problem, { limitMs = 120000, pauseMs = 1000 } = {}) {
  for (const deadline = Date.now() + limitMs; ;) {
    const seen = String(await attempt()).trim();
    if (pattern.test(seen)) return;
    if (Date.now() > deadline) throw Error(`${problem}: ${seen}`);
    await pause(pauseMs);
  }
}

/**
 * Waits until Android has started. It says `sys.boot_completed` many seconds before that, and goes on starting services and apps, which can fail, or be
 * started again, when a check already uses them. The home screen comes after the placeholder that Android shows first.
 * @param {(...args:string[])=>Promise<string>} adb
 */
export async function waitUntilStarted(adb, options) {
  await adb('shell', 'timeout 60 am wait-for-broadcast-idle > /dev/null 2>&1 || true');
  await showHome(adb, options);
}

/** Goes to the home screen and waits until it is there. An app is in the background only then, and Android may have to start the home screen again first. */
export async function showHome(adb, options) {
  await until(
    async () => {
      const home = (await adb('shell', 'cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME')).trim().split('\n').at(-1).split('/')[0].trim();
      await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
      const focus = (await adb('shell', 'dumpsys window | grep mCurrentFocus || true')).trim();
      return `${home !== 'com.android.settings' && focus.includes(` ${home}/`) ? 'shown' : 'not shown'}, home is ${home}, ${focus}`;
    },
    /^shown/,
    'The home screen does not appear',
    options
  );
}

/** Selects the service that stores backups. Android registers those services some seconds after it has booted. */
export async function selectBackupTransport(adb, transport, options) {
  await until(() => adb('shell', 'bmgr', 'transport', transport), /Selected transport/, 'The backup transport cannot be selected', options);
}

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
    await pause(pauseMs);
    if (!(await adb('shell', `pidof ${services} ${services}.persistent || true`)).trim()) break;
    if (Date.now() > deadline) throw Error(`Google Play services do not end:\n${await adb('shell', `ps -A -o PID,PPID,STAT,ETIME,NAME | grep ${services} || true`)}`);
  }
  console.log('Google Play services are off');
}
