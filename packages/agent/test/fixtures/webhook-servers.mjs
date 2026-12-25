// A provider's own webhook server in Docker, for the tests in which it delivers to an adapter (APP_MIXER_TEST_WEBHOOK_SERVERS).
// Image names start with docker.io, so that .github/scripts/docker-images.mjs leaves them out of the cache of ci.yml: GitLab alone takes 5 GB.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { waitFor } from '../../../core/test/fixtures/postgres-cluster.mjs';

const run = promisify(execFile);
const docker = (...args) => run('docker', args, { maxBuffer: 10 ** 7 }).then(result => result.stdout.trim());
const postgres = 'pgvector/pgvector:0.8.7-pg16';
const settings = values => Object.entries(values).flatMap(([name, value]) => ['-e', `${name}=${value}`]);

/** Download an image unless it is here already. A download of some GB is broken off now and then, so it gets three attempts. */
async function pull(image, attempts = 3) {
  const here = await docker('image', 'inspect', image).then(
    () => true,
    () => false
  );
  if (!here) await docker('pull', '-q', image).catch(error => (attempts > 1 ? pull(image, attempts - 1) : Promise.reject(error)));
}

/** Start containers in a network of their own. `gateway` is the address under which they reach this machine. */
async function group(name) {
  const network = `app-mixer-${name}-${randomUUID().slice(0, 8)}`;
  await docker('network', 'create', network);
  const containers = [];
  return {
    gateway: await docker('network', 'inspect', network, '-f', '{{(index .IPAM.Config 0).Gateway}}'),
    async start(alias, image, options = [], ...command) {
      const container = `${network}-${alias}`;
      await pull(image);
      containers.push(container);
      await docker('run', '-d', '--name', container, '--network', network, '--network-alias', alias, ...options, image, ...command);
      return container;
    },
    /** The port of this machine that leads to a container's port. */
    port: async (container, port) => Number((await docker('port', container, String(port))).split('\n')[0].split(':').at(-1)),
    async close() {
      for (const container of containers) await docker('rm', '-f', '-v', container).catch(() => {});
      await docker('network', 'rm', network);
    }
  };
}

/** A JSON API of a server. Fails for any answer outside 2xx. */
const client = (base, headers) => async (method, path, body) => {
  const response = await fetch(base + path, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000) }),
    text = await response.text();
  if (!response.ok) throw Error(`${method} ${path} was answered ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
};

/** The open-source Svix server, whose authors started the Standard Webhooks specification. It retries a failed delivery after about two seconds. */
export async function startSvix() {
  const servers = await group('svix');
  try {
    const database = await servers.start('database', postgres, settings({ POSTGRES_PASSWORD: 'test-only' }));
    await waitFor('the database of Svix', () => docker('exec', database, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'));
    const server = await servers.start('svix', 'docker.io/svix/svix-server:v1.105.0@sha256:f6f562e4a5da5203ed7e974ff40f1764411f71c72b9bbe42101d809eddf7fee0', [
      ...['-p', '127.0.0.1::8071'],
      ...settings({
        SVIX_DB_DSN: 'postgresql://postgres:test-only@database:5432/postgres',
        SVIX_QUEUE_TYPE: 'memory',
        SVIX_CACHE_TYPE: 'memory',
        SVIX_JWT_SECRET: randomUUID(),
        SVIX_WHITELABEL_HEADERS: true,
        // Svix waits up to a fifth less than that. After one second, a repeat could fall into the second of the first attempt and have the same signature.
        SVIX_RETRY_SCHEDULE: '[2,2]',
        SVIX_WHITELIST_SUBNETS: `["${servers.gateway}/32"]`
      })
    ]);
    const [token] = (await docker('exec', server, 'svix-server', 'jwt', 'generate')).match(/eyJ\S+/),
      api = client(`http://127.0.0.1:${await servers.port(server, 8071)}/api/v1`, { authorization: 'Bearer ' + token });
    await waitFor('Svix', () => api('GET', '/app/'));
    return { api, host: servers.gateway, close: servers.close };
  } catch (error) {
    await servers.close();
    throw error;
  }
}

/** GitLab with everything switched off that webhooks do not need. It takes some minutes to start. */
export async function startGitlab() {
  const servers = await group('gitlab');
  try {
    const omnibus = [
      "external_url 'http://gitlab.test'",
      "puma['worker_processes'] = 0",
      "sidekiq['concurrency'] = 5",
      "prometheus_monitoring['enable'] = false",
      "registry['enable'] = false",
      "gitlab_kas['enable'] = false",
      "gitlab_rails['usage_ping_enabled'] = false",
      "gitlab_rails['initial_gitlab_product_usage_data'] = false"
    ];
    const server = await servers.start('gitlab', 'docker.io/gitlab/gitlab-ce:19.7.0-ce.0@sha256:ee679d1bf127f7494bf39b8028193b4fab2dc71705856c19fc6f78ef94fc3716', [
        ...['--shm-size', '256m', '-p', '127.0.0.1::80'],
        ...settings({ GITLAB_ROOT_PASSWORD: randomUUID(), GITLAB_OMNIBUS_CONFIG: omnibus.join('; ') })
      ]),
      base = `http://127.0.0.1:${await servers.port(server, 80)}/api/v4`,
      token = 'glpat-' + randomUUID().replaceAll('-', '');
    // The container calls itself healthy long before that. Without a token the API answers 401.
    await waitFor('GitLab', async () => (await fetch(base + '/version')).status === 401, 1200);
    const create = "t = User.find_by_username('root').personal_access_tokens.build(scopes: ['api'], name: 'test', expires_at: 2.days.from_now)";
    await docker('exec', server, 'gitlab-rails', 'runner', `${create}; t.set_token('${token}'); t.save!`);
    const api = client(base, { 'private-token': token });
    await api('PUT', '/application/settings', { allow_local_requests_from_web_hooks_and_services: true });
    // The process that delivers would keep the old setting for up to a minute.
    await docker('exec', server, 'gitlab-ctl', 'restart', 'sidekiq');
    return { api, host: servers.gateway, close: servers.close };
  } catch (error) {
    await servers.close();
    throw error;
  }
}

/** Stands in for Snuba, in which Sentry searches its events: it finds nothing, so that the counts in an event are 0. */
async function emptySearch(host) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    // A new event is sent to /tests/…. The answer to a query names its columns.
    if (req.url.startsWith('/tests/')) return res.end('ok');
    const [, selected, groups] = JSON.parse(Buffer.concat(chunks)).query.match(/SELECT (.+?)(?: BY (.+?))? WHERE/s),
      columns = [selected, groups ?? []].join().split(/,\s*(?![^(]*\))/).filter(Boolean); // prettier-ignore
    const meta = columns.map(column => ({ name: column.match(/`(.+)`$/)?.[1] ?? column.trim(), type: 'String' }));
    res.end(JSON.stringify({ data: [], meta, profile: {}, trace_output: '' }));
  });
  server.listen(0, host);
  await once(server, 'listening');
  return server;
}

// Python that runs inside Sentry. The first makes a token for its REST API, the second takes in an error where Relay and Kafka would hand it over.
const sentryScripts = {
  token: `
from sentry.models.apitoken import ApiToken
from sentry.models.organization import Organization
from sentry.models.organizationmember import OrganizationMember
from sentry.users.models.user import User
user = User.objects.create(username="admin", email="admin@example.com", is_superuser=True)
OrganizationMember.objects.create(organization=Organization.objects.get(slug="sentry"), user_id=user.id, role="owner")
print(ApiToken.objects.create(user=user, scope_list=["org:admin", "org:integrations", "project:admin", "event:admin", "team:admin", "member:admin"]).plaintext_token)`,
  error: `
import sys, time
from sentry.event_manager import EventManager
from sentry.eventstore.processing import event_processing_store
from sentry.models.project import Project
from sentry.tasks.store import save_event
project = Project.objects.get(slug="internal")
manager = EventManager({"level": "error", "platform": "python", "exception": {"values": [{"type": "ValueError", "value": sys.argv[-1]}]}}, project=project)
manager.normalize()
data = {**manager.get_data(), "project": project.id}
save_event.delay(cache_key=event_processing_store.store(data), data=None, start_time=time.time(), event_id=data["event_id"], project_id=project.id)
print(data["event_id"])`
};

/**
 * Sentry 25.7.0, the last version on Docker Hub, with a database and Redis only. `error` creates an error event and returns its ID, `secret`
 * reads the client secret of an integration, and `publish` marks an integration as published, which on sentry.io its staff does.
 */
export async function startSentry() {
  const servers = await group('sentry');
  let search;
  const close = async () => {
    search?.close();
    await servers.close();
  };
  try {
    search = await emptySearch(servers.gateway);
    const database = await servers.start('database', postgres, settings({ POSTGRES_PASSWORD: 'test-only' }), '-c', 'fsync=off');
    await servers.start('redis', 'docker.io/library/redis:7.4.7-alpine@sha256:02f2cc4882f8bf87c79a220ac958f58c700bdec0dfb9b9ea61b62fb0e8f1bfcf');
    await waitFor('the database of Sentry', () => docker('exec', database, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'));
    // Sentry repeats a failed delivery after five minutes. Its task queue has a setting for that pause, here three seconds.
    const configured = 'echo "CELERY_ANNOTATIONS = {\'*\': {\'default_retry_delay\': 3}}" >> /etc/sentry/sentry.conf.py && exec /docker-entrypoint.sh "$@"',
      sentry = (alias, options, ...command) =>
        servers.start(
          alias,
          'docker.io/getsentry/sentry:25.7.0@sha256:d9c1afac5b9830a84785f5bcc017d5df5bb1cc6eb7c5b3377b65adf797746e89',
          [...options, ...environment, '--entrypoint', 'sh'],
          ...['-c', configured, 'sentry', ...command]
        ),
      environment = settings({
        SENTRY_SECRET_KEY: randomUUID(),
        SENTRY_POSTGRES_HOST: 'database',
        SENTRY_DB_USER: 'postgres',
        SENTRY_DB_PASSWORD: 'test-only',
        SENTRY_REDIS_HOST: 'redis',
        SNUBA: `http://${servers.gateway}:${search.address().port}`
      });
    const upgrade = await sentry('upgrade', [], 'upgrade', '--noinput', '--no-repair');
    if ((await docker('wait', upgrade)) !== '0') throw Error('Sentry could not create its tables: ' + (await docker('logs', '--tail', '5', upgrade)));
    const [web, worker] = await Promise.all([sentry('web', ['-p', '127.0.0.1::9000'], 'run', 'web'), sentry('worker', [], 'run', 'worker', '-c', '2')]),
      script = async (code, ...args) => (await docker('exec', worker, 'sh', '-c', 'echo "$1" > /tmp/script.py; shift; exec sentry exec /tmp/script.py "$@"', '-', code, ...args)).split('\n').at(-1),
      query = sql => docker('exec', database, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tAc', sql),
      base = `http://127.0.0.1:${await servers.port(web, 9000)}`,
      token = await script(sentryScripts.token);
    await waitFor('Sentry', async () => (await fetch(base + '/_health/')).ok);
    return {
      // Its web server drops a connection that is used again after an answer without a body.
      api: client(base + '/api/0', { authorization: 'Bearer ' + token, connection: 'close' }),
      host: servers.gateway,
      error: message => script(sentryScripts.error, message),
      secret: slug => query(`SELECT client_secret FROM sentry_apiapplication JOIN sentry_sentryapp app ON app.application_id = sentry_apiapplication.id WHERE slug = '${slug}'`),
      publish: slug => query(`UPDATE sentry_sentryapp SET status = 1 WHERE slug = '${slug}'`),
      close
    };
  } catch (error) {
    await close();
    throw error;
  }
}
