// GitHub's REST API as a real external provider for opt-in tests (APP_MIXER_TEST_GITHUB=1). One effect is one label in the
// repository, because a label can be created, read back and deleted with no more than `issues: write`, and notifies nobody.
// The label's description carries the idempotency key and the order. GitHub knows nothing of that key: the same order sent twice
// becomes two labels, unless the label's name is made from the key (`placeOnce`), which GitHub accepts only once.
import { randomBytes } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { createServer, connect } from 'node:net';
import { isDeepStrictEqual } from 'node:util';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// GitHub ends a request that it has not answered within 10 seconds
// (https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#timeouts), so a request that left no trace
// this long after the client closed its connection has no effect any more.
export const settleMs = 15000;
// GitHub does not say how soon a new label appears in the list. A test that counts labels waits this long first.
export const listedMs = 2000;
const prefix = 'app-mixer-';
const json = text => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** `batch` names the labels of one test, so that its worker processes and its cleanup agree on them. */
export function githubProvider({ batch = randomBytes(3).toString('hex'), env = process.env } = {}) {
  const api = new URL(env.GITHUB_API_URL || 'https://api.github.com'),
    host = api.hostname,
    port = Number(api.port) || 443,
    repository = env.GITHUB_REPOSITORY,
    token = env.GITHUB_TOKEN;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !token) throw Error('Set GITHUB_REPOSITORY=owner/name and GITHUB_TOKEN (with issues: write)');
  const labels = `${api.pathname.replace(/\/$/, '')}/repos/${repository}/labels`;
  /** One request on a fresh connection. `through` is the port of a local relay; TLS and its certificate check stay end to end. */
  const request = (method, path, { body, through, timeoutMs = 30000 } = {}) =>
    new Promise((resolve, reject) => {
      const text = body === undefined ? undefined : JSON.stringify(body);
      const sent = httpsRequest(
        {
          host: through ? '127.0.0.1' : host,
          port: through ?? port,
          servername: host,
          minVersion: 'TLSv1.3',
          agent: false,
          method,
          path,
          headers: {
            host,
            accept: 'application/vnd.github+json',
            authorization: 'Bearer ' + token,
            'user-agent': 'app-mixer-tests',
            'x-github-api-version': '2022-11-28',
            ...(text === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
          }
        },
        response => {
          let received = '';
          response.setEncoding('utf8');
          response.on('data', chunk => (received += chunk));
          response.on('end', () => {
            clearTimeout(timer);
            resolve({ status: response.statusCode, body: json(received) });
          });
          response.on('error', reject);
        }
      );
      const timer = setTimeout(() => sent.destroy(Object.assign(Error('provider request timed out'), { code: 'ETIMEDOUT' })), timeoutMs);
      sent.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      sent.end(text);
    });
  // Reads and deletes can be repeated without harm, so a hiccup at GitHub does not fail the test. A create never is: that is what is tested.
  const repeatable = async (method, path) => {
    for (let attempt = 1; ; attempt++) {
      const answer = await request(method, path).catch(error => ({ error }));
      if (!answer.error && answer.status < 500) return answer;
      if (attempt === 4) throw answer.error ?? Error(`GitHub answered ${answer.status} to ${method} four times`);
      await sleep(attempt * 1000);
    }
  };
  const refused = (what, answer) => Error(`GitHub refused to ${what}: ${answer.status} ${answer.body?.message ?? ''}`);
  const parse = label => {
    const { key, at, ...order } = json(label.description) ?? {};
    return { name: label.name, key, at, order };
  };
  const create = (name, key, order, options) =>
    request('POST', labels, { ...options, body: { name, color: 'ededed', description: JSON.stringify({ key, at: Math.floor(Date.now() / 1000), ...order }) } });
  /** Every label a test created, in this batch or an earlier one. */
  const all = async () => {
    const found = [];
    for (let page = 1; ; page++) {
      const answer = await repeatable('GET', `${labels}?per_page=100&page=${page}`);
      if (answer.status !== 200) throw refused('list labels', answer);
      found.push(...answer.body.filter(label => label.name.startsWith(prefix)).map(parse));
      if (answer.body.length < 100) return found;
    }
  };
  const remove = async found => {
    for (const { name } of found) {
      const answer = await repeatable('DELETE', `${labels}/${name}`);
      if (answer.status !== 204 && answer.status !== 404) throw refused('delete a label', answer);
    }
  };
  const mine = `${prefix}${batch}-`;
  return {
    batch,
    host,
    port,
    /** Creates a label for the order. Sent twice, it creates two. */
    async place(key, order, options) {
      const answer = await create(mine + randomBytes(16).toString('hex'), key, order, options);
      if (answer.status !== 201) throw refused('create a label', answer);
      return { created: true };
    },
    /** Creates the label that is named after the key, or returns the one that exists if it holds the same order. */
    async placeOnce(key, order, options) {
      const name = mine + key.replaceAll('-', ''),
        answer = await create(name, key, order, options);
      if (answer.status !== 201 && !(answer.status === 422 && answer.body.errors?.some(error => error.code === 'already_exists'))) throw refused('create a label', answer);
      if (answer.status === 422) {
        const existing = await repeatable('GET', `${labels}/${name}`);
        if (existing.status !== 200) throw refused('read a label', existing);
        if (!isDeepStrictEqual(parse(existing.body).order, order)) throw Error('Idempotency key reused for a different order');
      }
      return { receipt: name };
    },
    /** The orders GitHub holds for a key, read directly. */
    placed: async key => (await all()).filter(label => label.name.startsWith(mine) && label.key === key).map(label => label.order),
    /** Every order of this batch, with its key. */
    orders: async () => (await all()).filter(label => label.name.startsWith(mine)).map(({ key, order }) => ({ key, ...order })),
    /** Removes the labels of this batch, and those an interrupted run left behind more than an hour ago. */
    async cleanup() {
      const old = Date.now() / 1000 - 3600;
      await remove((await all()).filter(label => label.name.startsWith(mine) || label.at < old));
    }
  };
}

/**
 * A TCP relay in front of the provider that loses a request or its answer. It never sees plain text: in TLS 1.3 the client's first
 * encrypted record ends the handshake and the second one starts the request, so the handshake passes in every mode.
 *  - `pass` forwards both ways.
 *  - `lose-response` forwards the request and keeps the answer.
 *  - `lose-request` keeps the request.
 * In the last two the client sees the same thing: a connection that was accepted and then stays silent.
 */
export async function losingRelay(host, port) {
  const sockets = new Set(),
    state = { mode: 'pass', forwarded: 0, kept: 0 };
  const server = createServer(client => {
    const upstream = connect(port, host);
    let pending = Buffer.alloc(0),
      encrypted = 0,
      mode;
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    }
    client.on('error', () => {});
    upstream.on('error', () => client.destroy());
    client.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt16BE(3)) {
        const record = pending.subarray(0, 5 + pending.readUInt16BE(3));
        pending = pending.subarray(record.length);
        if (record[0] === 23 && ++encrypted === 2) {
          mode = state.mode;
          state[mode === 'lose-request' ? 'kept' : 'forwarded']++;
        }
        if (mode !== 'lose-request') upstream.write(record);
      }
    });
    upstream.on('data', chunk => {
      if (mode === undefined || mode === 'pass') client.write(chunk);
    });
    upstream.on('close', () => {
      if (mode === undefined || mode === 'pass') client.end();
    });
    // The client gives up or is killed. A forwarded request still runs to its end at the provider.
    client.on('close', () => {
      if (mode !== 'lose-response') upstream.destroy();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    port: server.address().port,
    close: () =>
      new Promise(resolve => {
        server.close(resolve);
        for (const socket of sockets) socket.destroy();
      })
  };
}
