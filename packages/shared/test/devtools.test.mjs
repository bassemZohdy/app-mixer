import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { closeBrowser, devtools } from './fixtures/devtools.mjs';

/** Accepts a WebSocket and calls `onCommand` with the socket at the first data that arrives. */
async function browserStandIn(t, onCommand) {
  const server = createServer();
  const sockets = new Set();
  server.on('upgrade', (request, socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.once('data', () => onCommand(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return `ws://127.0.0.1:${server.address().port}/`;
}
const idle = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });

test('FIX-075 a command fails when the browser ends before it has answered', { timeout: 20000 }, async t => {
  const client = await devtools(await browserStandIn(t, socket => socket.destroy()));
  await assert.rejects(client.send('Page.enable'), /ended the connection before it answered Page.enable/);
  await assert.rejects(client.send('Page.navigate'), /ended the connection before it answered Page.navigate/);
});

test('FIX-075 closing a browser that ends without an answer does not wait for one', { timeout: 20000 }, async t => {
  const browser = idle();
  t.after(() => browser.kill('SIGKILL'));
  const client = await devtools(
    await browserStandIn(t, socket => {
      browser.kill('SIGKILL');
      socket.destroy();
    })
  );
  const started = Date.now();
  await closeBrowser(browser, client, 15000);
  assert.ok(Date.now() - started < 10000, 'it should not use up the time that a browser has to end');
});

test('FIX-075 a browser that neither answers nor ends is stopped', { timeout: 20000 }, async t => {
  const browser = idle();
  t.after(() => browser.kill('SIGKILL'));
  await closeBrowser(browser, await devtools(await browserStandIn(t, () => {})), 300);
  assert.ok(browser.exitCode !== null || browser.signalCode !== null, 'the browser should have ended');
  await closeBrowser(browser, undefined);
});
