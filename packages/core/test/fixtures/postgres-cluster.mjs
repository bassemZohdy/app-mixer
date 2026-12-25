// PostgreSQL clusters in Docker for the opt-in failover tests. APP_MIXER_TEST_POSTGRES_FAILOVER names the kind:
// `docker` is a primary with a synchronous standby behind a TCP proxy. The test promotes the standby and repoints the proxy.
// `patroni` is three nodes managed by Patroni, with etcd, behind HAProxy. The cluster notices by itself that its primary is gone, and fails over.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, connect } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const run = promisify(execFile),
  kind = process.env.APP_MIXER_TEST_POSTGRES_FAILOVER,
  image = 'pgvector/pgvector:0.8.7-pg16',
  // Only the tests that cause a failover pull these two, so CI does not keep them with the other images (.github/scripts/docker-images.mjs).
  etcdImage = 'gcr.io/etcd-development/etcd:v3.6.9@sha256:38e46ab26aa2a82251d3f24cbbdaefe2e68a66346404ee4b7afe7e90db26805d',
  haproxyImage = 'docker.io/library/haproxy:3.0.33-alpine@sha256:eec148bb95375dd4cc6392b0a6fa29923cbe176a617edbeda95aa65cf4886042',
  password = 'failover-test-only';
export const failoverTests = ['docker', 'patroni'].includes(kind);
const docker = (...args) => run('docker', args, { maxBuffer: 10 ** 7 }).then(result => result.stdout.trim());
/** The port on this machine at which Docker publishes a port of a container. */
async function published(name, port = 5432) {
  const number = Number((await docker('port', name, port + '/tcp')).split('\n')[0].split(':').pop());
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw Error(`Could not read the published port of ${name}`);
  return number;
}
export async function waitFor(description, check, attempts = 120) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await delay(500);
  }
  throw Error(
    `Timed out waiting for ${description}` +
      (last
        ? `: ${String(last.stderr || last.message)
            .trim()
            .slice(0, 400)}`
        : '')
  );
}

/** Forwards TCP connections to a target that can be changed or removed. */
async function proxy() {
  let target;
  const sockets = new Set();
  const server = createServer(client => {
    if (!target) {
      client.destroy();
      return;
    }
    const upstream = connect(target.port, '127.0.0.1');
    sockets.add(client).add(upstream);
    for (const [a, b] of [
      [client, upstream],
      [upstream, client]
    ]) {
      a.pipe(b);
      a.on('error', () => b.destroy());
      a.on('close', () => {
        b.destroy();
        sockets.delete(a);
      });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    point: next => {
      target = next;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(() => resolve()));
    }
  };
}

/** `promote` makes the standby the new primary. In a cluster that fails over on its own it waits until that has happened. */
export const startCluster = () => (kind === 'patroni' ? startPatroni() : startPair());

async function startPair() {
  const id = randomUUID().slice(0, 8),
    network = 'am-cluster-' + id,
    primary = 'am-cprimary-' + id,
    standby = 'am-cstandby-' + id,
    front = await proxy();
  const cleanup = async () => {
    await front.close();
    await docker('rm', '-fv', primary, standby).catch(() => {});
    await docker('network', 'rm', network).catch(() => {});
  };
  try {
    await docker('network', 'create', network);
    await docker(
      'run',
      '-d',
      '--name',
      primary,
      '--network',
      network,
      '-e',
      'POSTGRES_PASSWORD=' + password,
      '-p',
      '127.0.0.1::5432',
      image,
      'postgres',
      '-c',
      'wal_level=replica',
      '-c',
      'max_wal_senders=5',
      '-c',
      'synchronous_standby_names=*',
      '-c',
      'synchronous_commit=remote_apply',
      '-c',
      'max_connections=200'
    );
    // The image first runs a temporary server on the socket only; a TCP check passes only for the real server.
    await waitFor('the primary', () => docker('exec', primary, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'));
    await docker('exec', primary, 'bash', '-c', 'echo "host replication all all scram-sha-256" >> "$PGDATA/pg_hba.conf"');
    await docker('exec', '-u', 'postgres', primary, 'psql', '-U', 'postgres', '-c', 'SELECT pg_reload_conf()');
    await docker(
      'run',
      '-d',
      '--name',
      standby,
      '--network',
      network,
      '-e',
      'PGPASSWORD=' + password,
      '-p',
      '127.0.0.1::5432',
      '--entrypoint',
      'bash',
      image,
      '-c',
      `chown postgres "$PGDATA" && chmod 700 "$PGDATA" && gosu postgres pg_basebackup -h ${primary} -U postgres -D "$PGDATA" -R -X stream && exec gosu postgres postgres -c hot_standby=on -c max_connections=200`
    );
    await waitFor(
      'a synchronous standby',
      async () => (await docker('exec', '-u', 'postgres', primary, 'psql', '-U', 'postgres', '-Atc', 'SELECT sync_state FROM pg_stat_replication')).trim() === 'sync'
    );
    const primaryPort = await published(primary),
      standbyPort = await published(standby);
    front.point({ port: primaryPort });
    return {
      url: `postgresql://postgres:${password}@127.0.0.1:${front.port}/postgres`,
      killPrimary: () => docker('kill', primary),
      promote: async () => {
        await docker('exec', '-u', 'postgres', standby, 'psql', '-U', 'postgres', '-c', 'SELECT pg_promote()');
        await waitFor('promotion', async () => (await docker('exec', '-u', 'postgres', standby, 'psql', '-U', 'postgres', '-Atc', 'SELECT pg_is_in_recovery()')).trim() === 'f');
        front.point({ port: standbyPort });
      },
      cleanup
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// Patroni's own defaults: a primary renews its lease in etcd every 10 seconds, gives up its role when it cannot for another 10, and
// after 30 seconds without a renewal the synchronous standby takes over. A write waits until a second node has it.
const settings = {
  ttl: 30,
  loop_wait: 10,
  retry_timeout: 10,
  synchronous_mode: true,
  synchronous_mode_strict: true,
  postgresql: { use_pg_rewind: true, parameters: { max_connections: 200 } }
};
// The configuration that Patroni's documentation gives for HAProxy: only the node that says it is the primary gets connections,
// and those to a node that no longer does are closed.
const haproxy = nodes => `
defaults
  mode tcp
  retries 2
  timeout client 30m
  timeout connect 4s
  timeout server 30m
  timeout check 5s
resolvers docker
  nameserver dns 127.0.0.11:53
listen primary
  bind *:5000
  option httpchk GET /primary
  http-check expect status 200
  default-server inter 3s fall 3 rise 2 on-marked-down shutdown-sessions resolvers docker init-addr libc,none
${nodes.map(node => `  server ${node} ${node}:5432 check port 8008`).join('\n')}
`;

// Patroni has no image of its own. The one below is built once per version of these instructions.
const patroniDockerfile = `
FROM ${image}
RUN apt-get update \\
  && apt-get install -y --no-install-recommends python3-venv \\
  && rm -rf /var/lib/apt/lists/* \\
  && python3 -m venv /opt/patroni \\
  && /opt/patroni/bin/pip install --no-cache-dir 'patroni[etcd3]==4.1.6' 'psycopg[binary]==3.3.11'
USER postgres
ENTRYPOINT ["/opt/patroni/bin/patroni"]
`;
async function patroniImage() {
  const name = 'app-mixer-patroni:' + createHash('sha256').update(patroniDockerfile).digest('hex').slice(0, 12);
  if (!(await docker('image', 'ls', '-q', name))) {
    const build = run('docker', ['build', '-q', '-t', name, '-'], { maxBuffer: 10 ** 7 });
    build.child.stdin.end(patroniDockerfile);
    await build;
  }
  return name;
}

/** Three nodes that talk to each other and to etcd on an inner network, and to applications on an outer one. */
export async function startPatroni() {
  const id = randomUUID().slice(0, 8),
    names = [1, 2, 3].map(n => `am-node${n}-${id}`),
    [etcd, front] = [`am-etcd-${id}`, `am-front-${id}`],
    [inner, outer] = [`am-inner-${id}`, `am-outer-${id}`],
    cleanup = async () => {
      await docker('rm', '-fv', ...names, etcd, front).catch(() => {});
      await docker('network', 'rm', inner, outer).catch(() => {});
    },
    patroni = name =>
      JSON.stringify({
        scope: 'app-mixer',
        name,
        restapi: { listen: '0.0.0.0:8008', connect_address: `${name}.inner:8008` },
        etcd3: { host: `${etcd}:2379` },
        bootstrap: { dcs: settings, initdb: [{ encoding: 'UTF8' }, 'data-checksums'] },
        postgresql: {
          listen: '0.0.0.0:5432',
          connect_address: `${name}.inner:5432`,
          data_dir: '/var/lib/postgresql/data/cluster',
          bin_dir: '/usr/lib/postgresql/16/bin',
          authentication: { superuser: { username: 'postgres', password }, replication: { username: 'replicator', password } },
          pg_hba: ['local all all trust', 'host replication replicator all scram-sha-256', 'host all all all scram-sha-256']
        }
      });
  try {
    const nodeImage = await patroniImage();
    await docker('network', 'create', '--internal', inner);
    await docker('network', 'create', outer);
    await docker(...['run', '-d', '--name', etcd, '--network', inner, etcdImage], ...['etcd', '--listen-client-urls', 'http://0.0.0.0:2379', '--advertise-client-urls', `http://${etcd}:2379`]);
    for (const name of names) {
      await docker(
        ...['create', '--name', name, '--hostname', name, '--network', outer, '-p', '127.0.0.1::5432', '-p', '127.0.0.1::8008'],
        ...['-e', 'PATRONI_CONFIGURATION=' + patroni(name), nodeImage]
      );
      await docker('network', 'connect', '--alias', name + '.inner', inner, name);
      await docker('start', name);
    }
    await docker(
      ...['run', '-d', '--name', front, '--network', outer, '-p', '127.0.0.1::5000', '-e', 'CONFIG=' + haproxy(names), haproxyImage],
      ...['sh', '-c', 'printf %s "$CONFIG" > /tmp/haproxy.cfg && exec haproxy -W -db -f /tmp/haproxy.cfg']
    );
    const address = port => `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`,
      // Docker publishes other ports each time a container starts.
      locate = async node => Object.assign(node, { url: address(await published(node.name)), api: `http://127.0.0.1:${await published(node.name, 8008)}` }),
      nodes = await Promise.all(names.map(name => locate({ name }))),
      frontPort = await published(front, 5000),
      // Whichever node answers knows the members that the cluster has at the moment.
      members = () => Promise.any(nodes.map(async ({ api }) => (await (await fetch(api + '/cluster', { signal: AbortSignal.timeout(2000) })).json()).members)),
      whole = () =>
        waitFor(
          'a primary and two streaming standbys, one of them synchronous',
          async () => {
            const list = await members();
            return list.length === 3 && list.every(({ role, state }) => state === (role === 'leader' ? 'running' : 'streaming')) && list.some(({ role }) => role === 'sync_standby');
          },
          300
        ),
      primary = async () => (await members()).find(({ role }) => role === 'leader')?.name;
    await whole();
    const cluster = {
      url: address(frontPort),
      nodes,
      primary,
      whole,
      killPrimary: async () => docker('kill', await primary()),
      /** Cut the primary off from the other nodes and etcd. Applications can still reach it. */
      isolatePrimary: async () => {
        const name = await primary();
        await docker('network', 'disconnect', inner, name);
        return name;
      },
      reconnect: name => docker('network', 'connect', '--alias', name + '.inner', inner, name),
      restart: async name => {
        await docker('start', name);
        await locate(nodes.find(node => node.name === name));
      },
      promote: () => waitFor('the cluster to fail over', () => reachable(frontPort), 240),
      logs: name => run('docker', ['logs', name], { maxBuffer: 10 ** 8 }).then(({ stdout, stderr }) => stdout + stderr),
      cleanup
    };
    await cluster.promote();
    return cluster;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Whether a PostgreSQL server answers at a port. HAProxy accepts a connection also when no node is a primary, and closes it at once. */
const reachable = port =>
  new Promise(resolve => {
    const socket = connect(port, '127.0.0.1', () => socket.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]))); // SSLRequest, answered with one letter
    socket.setTimeout(2000, () => socket.destroy());
    socket.once('data', () => {
      resolve(true);
      socket.destroy();
    });
    socket.on('error', () => {});
    socket.on('close', () => resolve(false));
  });
