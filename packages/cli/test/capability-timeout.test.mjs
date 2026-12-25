import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../dist/index.js';
const token = 'capability-secret-at-least-thirty-two-characters';
// The upstream limit for tests that make a fresh proxy give up. Its first call loads the HTTP client and connects, which takes about 20 ms on an idle
// machine and over 500 ms on a busy one; with a limit below that, the proxy gives up before the call arrives and the test measures nothing.
const proxyLimitMs = 2000;
async function start(target, env) {
  const child = spawn(process.execPath, ['server.mjs'], { cwd: target, env: { ...process.env, PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    let output = '',
      errors = '';
    child.stderr.on('data', chunk => (errors += chunk));
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
    child.once('error', reject);
    child.once('exit', code => reject(Error('Server exited ' + code + ': ' + errors)));
  });
  return { child, url };
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit');
  child.kill();
  await exit;
}

test('capability upload deadline releases capacity even while a client slowly sends data', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-upload-timeout-'));
  let upstream,
    child,
    upload,
    drip,
    calls = 0;
  try {
    upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
      }
      calls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"result":"ok"}');
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const target = await createProject('upload-app', dir),
      app = await start(target, {
        CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`,
        CAPABILITY_TOKEN: token,
        CAPABILITY_MAX_IN_FLIGHT: '1',
        CAPABILITY_UPLOAD_TIMEOUT_MS: '500'
      });
    child = app.child;
    const headers = { origin: app.url, 'content-type': 'application/json' };
    // A client that is still writing when the server closes the timed-out upload can be reset before it reads the 408 (Windows
    // drops received data on a reset), so the outcomes accepted here are the 408 or a closed connection, no earlier than the
    // deadline; the status itself is asserted below with a client that has stopped sending.
    const started = Date.now();
    const outcome = await new Promise(resolve => {
      upload = request(app.url + '/api/capabilities/example', { method: 'POST', headers }, res => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode }));
      });
      upload.on('error', error => resolve({ error }));
      upload.write('{');
      drip = setInterval(() => upload.write(' '), 25);
    });
    clearInterval(drip);
    assert.ok(Date.now() - started >= 450, 'the upload ended no earlier than the deadline');
    if (outcome.status !== undefined) assert.equal(outcome.status, 408);
    else assert.match(String(outcome.error?.code ?? outcome.error?.message), /^(ECONNRESET|EPIPE|socket hang up)$/);
    const stopped = new Promise((resolve, reject) => {
      const req = request(app.url + '/api/capabilities/example', { method: 'POST', headers }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', error => reject(new Error('Stopped upload failed', { cause: error })));
      req.write('{');
    });
    assert.equal(await stopped, 408);
    assert.equal(calls, 0);
    const call = body =>
      fetch(app.url + '/api/capabilities/example', { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' }, body }).catch(error => {
        throw new Error(`Capability request failed (body length ${body.length})`, { cause: error });
      });
    assert.equal((await call('{')).status, 400);
    assert.equal((await call(JSON.stringify({ text: 'x'.repeat(1024 * 1024) }))).status, 413);
    assert.equal(calls, 0);
    const fragmented = await new Promise((resolve, reject) => {
      const req = request(app.url + '/api/capabilities/example', { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' } }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', error => reject(new Error('Fragmented upload failed', { cause: error })));
      req.write('{');
      setTimeout(() => req.end('}'), 25);
    });
    assert.equal(fragmented, 200);
    assert.equal((await call('{}')).status, 200);
    assert.equal(calls, 2);
    assert.match(await readFile(join(target, '.env.example'), 'utf8'), /^# CAPABILITY_UPLOAD_TIMEOUT_MS=5000$/m);
  } finally {
    clearInterval(drip);
    upload?.destroy();
    if (child) await stop(child);
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('generated server rejects invalid capability upload deadlines', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-upload-invalid-'));
  try {
    const target = await createProject('upload-app', dir);
    for (const value of ['0', '99', '30001', '0100', 'abc', '']) {
      const child = spawn(process.execPath, ['server.mjs'], { cwd: target, env: { ...process.env, PORT: '0', CAPABILITY_UPLOAD_TIMEOUT_MS: value }, stdio: ['ignore', 'ignore', 'pipe'] }),
        errors = [];
      child.stderr.on('data', chunk => errors.push(String(chunk)));
      const [code] = await once(child, 'exit');
      assert.notEqual(code, 0);
      assert.match(errors.join(''), /Invalid CAPABILITY_UPLOAD_TIMEOUT_MS/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('capability proxy bounds in-flight requests and frees capacity after completion', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-concurrency-'));
  let upstream,
    child,
    release,
    started,
    calls = 0;
  const gate = new Promise(resolve => (release = resolve)),
    entered = new Promise(resolve => (started = resolve));
  try {
    upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
      }
      calls++;
      if (calls === 1) {
        started();
        await gate;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: 'ok' }));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const target = await createProject('concurrency-app', dir),
      app = await start(target, { CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`, CAPABILITY_TOKEN: token, CAPABILITY_MAX_IN_FLIGHT: '1' });
    child = app.child;
    const call = () => fetch(app.url + '/api/capabilities/example', { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' }, body: '{}' });
    const first = call();
    await entered;
    const busy = await call();
    assert.equal(busy.status, 503);
    assert.deepEqual(await busy.json(), { error: 'Capability proxy busy' });
    assert.equal(calls, 1);
    release();
    assert.equal((await first).status, 200);
    assert.equal((await call()).status, 200);
    assert.equal(calls, 2);
    assert.match(await readFile(join(target, '.env.example'), 'utf8'), /^# CAPABILITY_MAX_IN_FLIGHT=10$/m);
  } finally {
    release();
    if (child) await stop(child);
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('generated server rejects invalid capability concurrency limits', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-concurrency-invalid-'));
  try {
    const target = await createProject('concurrency-app', dir);
    for (const value of ['0', '101', '01', '1.5', 'abc', '']) {
      const child = spawn(process.execPath, ['server.mjs'], { cwd: target, env: { ...process.env, PORT: '0', CAPABILITY_MAX_IN_FLIGHT: value }, stdio: ['ignore', 'ignore', 'pipe'] }),
        errors = [];
      child.stderr.on('data', chunk => errors.push(String(chunk)));
      const [code] = await once(child, 'exit');
      assert.notEqual(code, 0);
      assert.match(errors.join(''), /Invalid CAPABILITY_MAX_IN_FLIGHT/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('capability proxy frees an admitted slot when an upload disconnects', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-concurrency-disconnect-'));
  let upstream, child, upload;
  try {
    upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"result":"ok"}');
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const target = await createProject('concurrency-app', dir),
      app = await start(target, {
        CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`,
        CAPABILITY_TOKEN: token,
        CAPABILITY_MAX_IN_FLIGHT: '1',
        CAPABILITY_UPLOAD_TIMEOUT_MS: '5000'
      });
    child = app.child;
    upload = request(app.url + '/api/capabilities/example', { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' } });
    upload.on('error', () => {});
    upload.write('{');
    const call = () => fetch(app.url + '/api/capabilities/example', { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' }, body: '{}' });
    let busy = false;
    for (let i = 0; i < 100; i++) {
      if ((await call()).status === 503) {
        busy = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(busy, true);
    upload.destroy();
    let recovered = false;
    for (let i = 0; i < 100; i++) {
      if ((await call()).status === 200) {
        recovered = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(recovered, true);
  } finally {
    upload?.destroy();
    if (child) await stop(child);
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('capability proxy releases its slot after an upstream timeout without replaying the call', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-concurrency-timeout-'));
  let upstream,
    child,
    release,
    started,
    calls = 0;
  const gate = new Promise(resolve => (release = resolve)),
    entered = new Promise(resolve => (started = resolve));
  try {
    upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
      }
      calls++;
      if (calls === 1) {
        started();
        await gate;
      }
      if (!res.destroyed) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
      }
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const target = await createProject('concurrency-app', dir),
      app = await start(target, {
        CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`,
        CAPABILITY_TOKEN: token,
        CAPABILITY_MAX_IN_FLIGHT: '1',
        CAPABILITY_TIMEOUT_MS: String(proxyLimitMs)
      });
    child = app.child;
    const call = () => fetch(app.url + '/api/capabilities/example', { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' }, body: '{}' });
    const first = call();
    // If the proxy gave up before the call arrived, `entered` would never settle, and the proxy and upstream left open would keep this file running.
    await Promise.race([entered, first]);
    assert.equal(calls, 1, 'the call reached the upstream before the proxy gave up');
    assert.equal((await first).status, 502);
    assert.equal(calls, 1);
    assert.equal((await call()).status, 200);
    assert.equal(calls, 2);
  } finally {
    release();
    if (child) await stop(child);
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('generated proxy reads and writes a maximum-size record with explicitly raised bounds', { timeout: 30000 }, async () => {
  const { CapabilityRegistry, SqliteDataProvider, registerDataCapability, createCapabilityServer } = await import('../../core/dist/index.js'),
    dir = await mkdtemp(join(tmpdir(), 'capability-response-')),
    provider = new SqliteDataProvider(':memory:'),
    registry = new CapabilityRegistry(() => {});
  let upstream, defaultUpstream, child;
  try {
    const payload = 'x'.repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify({ text: '' })));
    provider.put({ tenantId: 'tenant', applicationId: 'demo' }, 'items', 'large', { text: payload }, null);
    for (const operation of ['get', 'put'])
      registerDataCapability(registry, provider, {
        candidate: { operationId: `items.${operation}`, method: operation === 'get' ? 'GET' : 'PUT', path: '/items' },
        applicationId: 'demo',
        collection: 'items',
        operation,
        authorize: () => true,
        validate: () => true
      });
    registry.register({ operationId: 'too-big', method: 'GET', path: '/large' }, { authorize: () => true, validate: () => true, execute: () => ({ text: 'x'.repeat(2 * 1024 * 1024) }) });
    upstream = createCapabilityServer({
      registry: registry,
      authenticate: req => (req.headers.authorization === `Bearer ${token}` ? { tenantId: 'tenant', principalId: 'user' } : undefined),
      auditFailure: () => {},
      limits: { maxRequestBytes: 2 * 1024 * 1024 }
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const target = await createProject('response-app', dir),
      base = { CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`, CAPABILITY_TOKEN: token },
      call = (url, op, input) => fetch(`${url}/api/capabilities/${op}`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    let app = await start(target, base);
    child = app.child;
    assert.equal((await call(app.url, 'items.get', { id: 'large' })).status, 502);
    assert.equal((await call(app.url, 'items.put', { id: 'written', expectedRevision: null, value: { text: payload } })).status, 413);
    await stop(child);
    defaultUpstream = createCapabilityServer({ registry: registry, authenticate: () => ({ tenantId: 'tenant', principalId: 'user' }), auditFailure: () => {} });
    defaultUpstream.listen(0, '127.0.0.1');
    await once(defaultUpstream, 'listening');
    app = await start(target, { ...base, CAPABILITY_URL: `http://127.0.0.1:${defaultUpstream.address().port}/capabilities/`, CAPABILITY_REQUEST_MAX_BYTES: String(2 * 1024 * 1024) });
    child = app.child;
    assert.equal((await call(app.url, 'items.put', { id: 'written', expectedRevision: null, value: { text: payload } })).status, 413);
    await stop(child);
    app = await start(target, { ...base, CAPABILITY_RESPONSE_MAX_BYTES: String(2 * 1024 * 1024), CAPABILITY_REQUEST_MAX_BYTES: String(2 * 1024 * 1024) });
    child = app.child;
    const result = await call(app.url, 'items.get', { id: 'large' });
    assert.equal(result.status, 200);
    assert.equal((await result.json()).result.value.text, payload);
    const written = await call(app.url, 'items.put', { id: 'written', expectedRevision: null, value: { text: payload } });
    assert.equal(written.status, 200);
    assert.equal(provider.get({ tenantId: 'tenant', applicationId: 'demo' }, 'items', 'written').value.text, payload);
    assert.equal((await call(app.url, 'items.put', { id: 'oversized', expectedRevision: null, value: { text: 'x'.repeat(2 * 1024 * 1024) } })).status, 413);
    assert.equal(provider.get({ tenantId: 'tenant', applicationId: 'demo' }, 'items', 'oversized'), undefined);
    assert.equal((await call(app.url, 'too-big', {})).status, 502);
    await stop(child);
    app = await start(target, { ...base, CAPABILITY_RESPONSE_MAX_BYTES: String(8 * 1024 * 1024) });
    child = app.child;
    assert.equal((await call(app.url, 'too-big', {})).status, 200);
    assert.match(await readFile(join(target, '.env.example'), 'utf8'), /^CAPABILITY_RESPONSE_MAX_BYTES=1048576$/m);
    assert.match(await readFile(join(target, '.env.example'), 'utf8'), /^CAPABILITY_REQUEST_MAX_BYTES=1048576$/m);
  } finally {
    if (child) await stop(child);
    for (const server of [upstream, defaultUpstream])
      if (server) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    provider.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('generated server rejects invalid capability request and response limits', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-response-invalid-'));
  try {
    const target = await createProject('response-app', dir);
    for (const setting of ['CAPABILITY_RESPONSE_MAX_BYTES', 'CAPABILITY_REQUEST_MAX_BYTES'])
      for (const value of ['0', '1048575', '8388609', '01048576', 'abc', '']) {
        const child = spawn(process.execPath, ['server.mjs'], { cwd: target, env: { ...process.env, PORT: '0', [setting]: value }, stdio: ['ignore', 'ignore', 'pipe'] }),
          errors = [];
        child.stderr.on('data', chunk => errors.push(String(chunk)));
        const [code] = await once(child, 'exit');
        assert.notEqual(code, 0);
        assert.match(errors.join(''), new RegExp('Invalid ' + setting));
      }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('generated capability proxy honors its bounded timeout without replaying slow work', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-timeout-'));
  let upstream,
    child,
    calls = 0,
    completed = 0;
  try {
    upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
      }
      calls++;
      await new Promise(resolve => setTimeout(resolve, proxyLimitMs + 500));
      completed++;
      if (!res.destroyed) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ result: 'done' }));
      }
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const target = await createProject('timeout-app', dir),
      base = { CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`, CAPABILITY_TOKEN: token },
      call = async url => fetch(url + '/api/capabilities/example', { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: '{}' });
    let app = await start(target, { ...base, CAPABILITY_TIMEOUT_MS: String(proxyLimitMs) });
    child = app.child;
    const timed = await call(app.url);
    assert.equal(timed.status, 502);
    assert.equal((await timed.text()).includes(token), false);
    for (let i = 0; i < 1000 && completed === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    assert.equal(completed, 1);
    await stop(child);
    child = undefined;
    app = await start(target, { ...base, CAPABILITY_TIMEOUT_MS: '15000' });
    child = app.child;
    const result = await call(app.url);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { result: 'done' });
    assert.equal(calls, 2);
    assert.match(await readFile(join(target, '.env.example'), 'utf8'), /^CAPABILITY_TIMEOUT_MS=5000$/m);
  } finally {
    if (child) await stop(child);
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('generated server rejects invalid capability timeout configuration at startup', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'capability-timeout-invalid-'));
  try {
    const target = await createProject('timeout-app', dir);
    for (const value of ['0', '99', '30001', '0100', 'abc', '']) {
      const child = spawn(process.execPath, ['server.mjs'], { cwd: target, env: { ...process.env, PORT: '0', CAPABILITY_TIMEOUT_MS: value }, stdio: ['ignore', 'ignore', 'pipe'] }),
        errors = [];
      child.stderr.on('data', chunk => errors.push(String(chunk)));
      const [code] = await once(child, 'exit');
      assert.notEqual(code, 0);
      assert.match(errors.join(''), /Invalid CAPABILITY_TIMEOUT_MS/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a proxy timeout during staged verification requires a later status check', { timeout: 20000 }, async () => {
  const { CapabilityRegistry, SqliteStagedOperations, registerStagedCapability, registerStagedVerificationCapability, createCapabilityServer } = await import('../../core/dist/index.js'),
    dir = await mkdtemp(join(tmpdir(), 'capability-timeout-staged-')),
    store = new SqliteStagedOperations(':memory:'),
    registry = new CapabilityRegistry(() => {}),
    external = new CapabilityRegistry(() => {});
  let upstream,
    child,
    lookups = 0;
  try {
    const scope = { tenantId: 'tenant', applicationId: 'app' },
      actor = { tenantId: 'tenant', principalId: 'operator', origin: 'ui' };
    external.register(
      { operationId: 'pay', method: 'POST', path: '/pay' },
      {
        authorize: () => true,
        validate: () => true,
        execute: () => {
          throw Error('lost');
        }
      }
    );
    const op = store.stage(scope, 'pay', {});
    await assert.rejects(store.submit(scope, op.id, external, actor), /lost/);
    registerStagedCapability(registry, external, store, {
      candidate: { operationId: 'pay.get', method: 'POST', path: '/' },
      applicationId: 'app',
      externalOperationId: 'pay',
      operation: 'get',
      authorize: () => true,
      validate: () => true
    });
    registerStagedVerificationCapability(registry, store, {
      candidate: { operationId: 'pay.verify', method: 'POST', path: '/' },
      applicationId: 'app',
      externalOperationId: 'pay',
      authorize: () => true,
      authorizeOperation: () => true,
      timeoutMs: 10000,
      maxPending: 1,
      verify: async () => {
        lookups++;
        await new Promise(resolve => setTimeout(resolve, proxyLimitMs + 500));
        return 'applied';
      }
    });
    upstream = createCapabilityServer({
      registry: registry,
      authenticate: req => (req.headers.authorization === `Bearer ${token}` ? { tenantId: 'tenant', principalId: 'operator' } : undefined),
      auditFailure: () => {}
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const target = await createProject('timeout-app', dir),
      app = await start(target, { CAPABILITY_URL: `http://127.0.0.1:${upstream.address().port}/capabilities/`, CAPABILITY_TOKEN: token, CAPABILITY_TIMEOUT_MS: String(proxyLimitMs) });
    child = app.child;
    const call = (operation, input) =>
      fetch(`${app.url}/api/capabilities/${operation}`, { method: 'POST', headers: { origin: app.url, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    assert.equal((await call('pay.verify', { id: op.id, reference: 'case' })).status, 502);
    for (let i = 0; i < 1000 && store.get(scope, op.id).status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(store.get(scope, op.id).status, 'succeeded');
    assert.equal(lookups, 1);
    const status = await call('pay.get', { id: op.id });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).result.status, 'succeeded');
    assert.equal(store.listReconciliationEvidence(scope, op.id).length, 1);
  } finally {
    if (child) await stop(child);
    if (upstream) {
      upstream.closeAllConnections();
      await new Promise(resolve => upstream.close(resolve));
    }
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
