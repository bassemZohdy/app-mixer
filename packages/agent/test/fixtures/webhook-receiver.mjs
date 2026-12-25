// The receiving side of the tests in which a provider's own server delivers webhooks: an event ingress with its stores in a temporary SQLite
// file, and in front of it a listener that can turn a delivery away or lose the answer, so that the server has to deliver again.
import { createServer, request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createAgentEventIngress, SqliteAgentDefinitions, SqliteAgentRuns, SqliteAgentTriggers } from '../../dist/index.js';

const scope = { tenantId: 'tenant', agentId: 'agent' };
export const source = { tenantId: 'tenant', principalId: 'provider', sourceId: 'webhooks' };
const manifest = {
  manifestVersion: 1,
  ...scope,
  name: 'Agent',
  owner: { kind: 'organization', id: 'org' },
  administrators: ['admin'],
  servicePrincipalId: 'svc',
  model: { provider: 'local', model: 'test' },
  allowedCapabilities: [],
  lifecycle: { enabled: true, maxAttempts: 2, runTimeoutMs: 60000 },
  quotas: { maxConcurrentRuns: 1, maxTokensPerRun: 100, maxRunsPerDay: 100 }
};

/**
 * Listen on `host`, an address that the server's container can reach. `faults` takes one entry per coming delivery: `unavailable` answers 503
 * without passing it on, `answer lost` passes it on and then closes the connection. `deliveries` records what arrived, in order. `adapter`
 * may be replaced at any time, for a provider that tells the key or its installation only after it was given the address.
 */
export async function webhookReceiver(host, adapter) {
  const dir = mkdtempSync(join(tmpdir(), 'webhook-receiver-')),
    path = join(dir, 'runs.sqlite'),
    runs = new SqliteAgentRuns(path),
    triggers = new SqliteAgentTriggers(path),
    definitions = new SqliteAgentDefinitions(':memory:');
  definitions.save(scope.tenantId, manifest, 0);
  const receiver = { adapter, deliveries: [], faults: [] },
    { deliveries, faults } = receiver,
    current = Object.fromEntries(['authenticateRaw', 'mapAuthenticatedBody'].map(name => [name, (...request) => receiver.adapter[name](...request)])),
    ingress = createAgentEventIngress({ triggers, definitions, maxPending: 50, ...current, authorize: () => true });
  const front = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const delivery = { headers: req.headers, rawHeaders: req.rawHeaders, body: Buffer.concat(chunks), fault: faults.shift() };
    if (delivery.fault === 'unavailable') {
      deliveries.push({ ...delivery, status: 503 });
      res.writeHead(503).end();
      return;
    }
    const passed = request({ host: '127.0.0.1', port: ingress.address().port, method: req.method, path: req.url, headers: req.rawHeaders });
    passed.end(delivery.body);
    const [answer] = await once(passed, 'response');
    let text = '';
    for await (const chunk of answer) text += chunk;
    deliveries.push({ ...delivery, status: answer.statusCode, answer: JSON.parse(text) });
    if (delivery.fault === 'answer lost') res.destroy();
    else res.writeHead(answer.statusCode, answer.headers).end(text);
  });
  ingress.listen(0, '127.0.0.1');
  front.listen(0, host);
  await Promise.all([once(ingress, 'listening'), once(front, 'listening')]);
  return Object.assign(receiver, {
    url: `http://${host}:${front.address().port}/events`,
    /** The events that started a run, as the run sees them. */
    events: () => runs.list(scope).map(run => triggers.get(scope, run.runId)),
    async close() {
      for (const server of [front, ingress]) {
        server.closeAllConnections();
        server.close();
        await once(server, 'close');
      }
      for (const store of [triggers, runs, definitions]) store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
