// A small client of the DevTools protocol for tests in a real browser, and an orderly end of that browser. A browser that ends before it has answered must not
// keep a test waiting: its answer never comes, and a test process that waits for it goes on until the job is stopped.
import { once } from 'node:events';

/** Connects to a page of the browser. A command fails when the browser refuses it or the connection ends. */
export async function devtools(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(Error('The connection to the browser failed'));
  });
  let next = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(Error(message.error.message));
      else resolve(message.result);
    }
  };
  const ended = method => Error(`The browser ended the connection before it answered ${method}`);
  socket.onclose = () => {
    for (const { method, reject } of pending.values()) reject(ended(method));
    pending.clear();
  };
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        // A socket that is closing drops what it is given without an error.
        if (socket.readyState !== WebSocket.OPEN) return reject(ended(method));
        const id = ++next;
        pending.set(id, { method, resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
    close: () => socket.close()
  };
}

/** Closes the browser through DevTools, so that it stops writing to its profile before that is removed, and stops it if it has not ended after `patience` ms. */
export async function closeBrowser(browser, client, patience = 5000) {
  const running = () => browser.exitCode === null && browser.signalCode === null;
  const exited = running() ? once(browser, 'exit') : Promise.resolve();
  client?.send('Browser.close').catch(() => {});
  let timer;
  if (client) await Promise.race([exited, new Promise(resolve => (timer = setTimeout(resolve, patience)))]);
  clearTimeout(timer);
  client?.close();
  if (running()) browser.kill('SIGKILL');
  await exited;
}
