// How the storage checks reach an iOS Simulator (macOS with Xcode). It shares the host's network, so a page reaches the test server at 127.0.0.1.
// SIMULATOR_NAME picks the device (default: the first available iPhone on the newest iOS runtime).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const run = promisify(execFile);
const simctl = async (...args) => (await run('xcrun', ['simctl', ...args], { timeout: 300000, maxBuffer: 16 * 1024 * 1024 })).stdout;

/**
 * Picks and boots a simulator, and returns how to use it. After some boots a simulator opens no page until it is booted again. When it was asked for a page at
 * once after that, most restarts did not help either (43 of 58), and with a pause of `settleMs` most did (6 of 7). The pause does not prevent the first case.
 */
export async function bootSimulator({ settleMs = 60000 } = {}) {
  const devices = JSON.parse(await simctl('list', 'devices', 'available', '-j')).devices,
    candidates = Object.entries(devices)
      .filter(([runtime]) => /iOS/.test(runtime))
      .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
      .flatMap(([runtime, list]) => list.filter(device => /iPhone/.test(device.name)).map(device => ({ ...device, runtime }))),
    device = process.env.SIMULATOR_NAME ? candidates.find(item => item.name === process.env.SIMULATOR_NAME) : candidates[0];
  if (!device) throw Error('No available iPhone simulator');
  console.log('simulator', device.name, device.runtime, device.udid);
  /** Runs a command of simctl on this device. Options of the command itself belong before the device, as in `['launch', '--terminate-running-process']`. */
  const command = (name, ...args) => simctl(...[name].flat(), device.udid, ...args);
  const boot = async () => {
    const started = Date.now();
    await command('boot').catch(error => {
      if (!/current state: Booted/.test(String(error.stderr))) throw error;
    });
    await command('bootstatus', '-b');
    console.log(`simulator booted in ${Math.round((Date.now() - started) / 1000)} s`);
    await new Promise(resolve => setTimeout(resolve, settleMs));
  };
  const shutdown = () => command('shutdown').catch(() => {});
  await boot();
  return {
    command,
    shutdown,
    restart: async () => {
      await shutdown();
      await boot();
    },
    erase: async () => {
      await shutdown();
      await command('erase');
      await boot();
    }
  };
}
