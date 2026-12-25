// A provider's own server delivers signed webhooks to the adapter. It runs in a container on this machine, so the code that signs, retries
// and rotates keys is the provider's, not a simulation of it.
// Opt-in: APP_MIXER_TEST_WEBHOOK_SERVERS=gitlab,sentry,svix, or some of them. Needs Docker. Sentry starts within a minute or two, GitLab takes
// some minutes and about 4 GB of memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createGitlabWebhookAdapter, createSentryWebhookAdapter, createStandardWebhookAdapter } from '../dist/index.js';
import { waitFor } from '../../core/test/fixtures/postgres-cluster.mjs';
import { source, webhookReceiver } from './fixtures/webhook-receiver.mjs';
import { startGitlab, startSentry, startSvix } from './fixtures/webhook-servers.mjs';

const servers = process.env.APP_MIXER_TEST_WEBHOOK_SERVERS?.split(',') ?? [];
for (const server of servers) assert.ok(['gitlab', 'sentry', 'svix'].includes(server), `APP_MIXER_TEST_WEBHOOK_SERVERS names an unknown server: "${server}"`);
const options = (server, minutes) => ({ skip: !servers.includes(server) && 'set APP_MIXER_TEST_WEBHOOK_SERVERS', timeout: minutes * 60000 });
const signingKey = () => 'whsec_' + randomBytes(32).toString('base64');
const statuses = receiver => receiver.deliveries.map(delivery => delivery.status);
const ids = deliveries => new Set(deliveries.map(delivery => delivery.headers['webhook-id']));
const received = (receiver, count) => waitFor(`${count} deliveries`, () => receiver.deliveries.length >= count);
/** Whether an adapter with other keys accepts a delivery that arrived. */
const accepts = (adapter, { rawHeaders, body }) => adapter.authenticateRaw({ rawHeaders }, body) !== undefined;

test('Svix delivers to the Standard Webhooks adapter, retries by itself and rotates its key', options('svix', 5), async t => {
  const svix = await startSvix();
  t.after(svix.close);
  const secret = signingKey(),
    adapter = (secret, previousSecrets) => createStandardWebhookAdapter({ identity: source, agentId: 'agent', secret, previousSecrets }),
    receiver = await webhookReceiver(svix.host, adapter(secret));
  t.after(receiver.close);
  const app = await svix.api('POST', '/app/', { name: 'app-mixer' }),
    endpoint = await svix.api('POST', `/app/${app.id}/endpoint/`, { url: receiver.url, secret }),
    send = payload => svix.api('POST', `/app/${app.id}/msg/`, { eventType: payload.type, payload });

  // The first attempt is turned away. Svix tries again with the same message ID, but a new timestamp and signature.
  const paid = { type: 'invoice.paid', data: { id: 'in_1', note: 'żółć ✓ <b>&amp;</b>', amount: 12.5 } };
  receiver.faults.push('unavailable');
  const first = await send(paid);
  await received(receiver, 2);
  assert.deepEqual(statuses(receiver), [503, 202]);
  assert.deepEqual([...ids(receiver.deliveries)], [first.id]);
  assert.notEqual(receiver.deliveries[0].headers['webhook-signature'], receiver.deliveries[1].headers['webhook-signature']);

  // The event is stored, but the answer is lost. The next attempt is recognised, so the event starts one run.
  receiver.faults.push('answer lost');
  const second = await send({ type: 'invoice.voided', data: { id: 'in_2' } });
  await received(receiver, 4);
  assert.deepEqual(statuses(receiver).slice(2), [202, 200]);
  assert.deepEqual([...ids(receiver.deliveries.slice(2))], [second.id]);
  assert.equal(receiver.deliveries[3].answer.duplicate, true);

  // After a rotation Svix signs with both keys for a day: a receiver works with the old key, the new one or both, but not with another.
  const next = signingKey();
  await svix.api('POST', `/app/${app.id}/endpoint/${endpoint.id}/secret/rotate/`, { key: next });
  const third = await send({ type: 'invoice.paid', data: { id: 'in_3' } });
  await received(receiver, 5);
  assert.equal(receiver.deliveries[4].status, 202, 'the receiver still has the old key');
  assert.deepEqual(
    [adapter(next), adapter(next, [secret]), adapter(signingKey())].map(other => accepts(other, receiver.deliveries[4])),
    [true, true, false]
  );

  // Svix repeats an old message on request, still under its ID.
  await svix.api('POST', `/app/${app.id}/msg/${first.id}/endpoint/${endpoint.id}/resend/`, {});
  await received(receiver, 6);
  assert.deepEqual([receiver.deliveries[5].status, receiver.deliveries[5].headers['webhook-id']], [200, first.id]);

  const events = new Map(receiver.events().map(event => [event.eventId, event]));
  assert.equal(receiver.events().length, 3, 'one run per message');
  for (const { id, eventType, payload } of [first, second, third]) assert.deepEqual([events.get(id)?.eventType, events.get(id)?.payload], [eventType, payload]);
  assert.deepEqual(events.get(first.id).payload, paid);

  // An endpoint whose key the receiver does not have: every attempt is refused, and Svix records why.
  const stranger = await svix.api('POST', `/app/${app.id}/endpoint/`, { url: receiver.url, secret: signingKey() }),
    refused = await send({ type: 'invoice.paid', data: { id: 'in_4' } });
  const attempts = await waitFor('Svix to give up', async () => {
    const { data } = await svix.api('GET', `/app/${app.id}/attempt/endpoint/${stranger.id}/`);
    return data.length === 3 && data;
  });
  assert.deepEqual(new Set(attempts.map(attempt => attempt.responseStatusCode)), new Set([401]));
  assert.equal(receiver.events().filter(event => event.eventId === refused.id).length, 1, 'only the delivery signed with the known key started a run');
});

test('GitLab delivers to its adapter, a resent event is recognised, and its token can be replaced', options('gitlab', 15), async t => {
  const gitlab = await startGitlab();
  t.after(gitlab.close);
  const { api } = gitlab,
    [token, next] = [signingKey(), signingKey()],
    adapter = (signingToken, previousSigningTokens, eventType = 'gitlab.issue') => createGitlabWebhookAdapter({ identity: source, agentId: 'agent', eventType, signingToken, previousSigningTokens }),
    receiver = await webhookReceiver(gitlab.host, adapter(next, [token]));
  t.after(receiver.close);
  const project = '/projects/' + (await api('POST', '/projects', { name: 'app-mixer' })).id,
    subscribe = (events, settings, url = receiver.url) => api('POST', project + '/hooks', { url, push_events: false, ...settings, [events]: true }),
    open = title => api('POST', project + '/issues', { title }),
    // GitLab does not repeat a delivery that failed. It records it, and somebody has to ask for another attempt.
    resend = async (hook, status) => {
      const find = async () => (await api('GET', `${project}/hooks/${hook.id}/events`)).find(event => event.response_status === status),
        event = await waitFor(`GitLab to record "${status}"`, find);
      return (await api('POST', `${project}/hooks/${hook.id}/events/${event.id}/resend`)).response_status;
    };
  const hook = await subscribe('issues_events', { signing_token: token });

  // The first attempt is turned away. The resent one has the same ID.
  const title = 'żółć ✓ <b>&amp;</b>';
  receiver.faults.push('unavailable');
  await open(title);
  assert.equal(await resend(hook, '503'), 202);
  assert.deepEqual(statuses(receiver), [503, 202]);
  assert.equal(ids(receiver.deliveries).size, 1);

  // The event is stored, but the answer is lost. The resent one is recognised, so the event starts one run.
  receiver.faults.push('answer lost');
  await open('second');
  assert.equal(await resend(hook, 'internal error'), 200);
  assert.equal(ids(receiver.deliveries.slice(2)).size, 1);
  assert.equal(receiver.deliveries[3].answer.duplicate, true);

  // Another signing token. GitLab signs with the new one only, and the receiver has had both from the start.
  await api('PUT', `${project}/hooks/${hook.id}`, { url: receiver.url, signing_token: next });
  await open('third');
  await received(receiver, 5);
  assert.equal(receiver.deliveries[4].status, 202);
  assert.deepEqual(
    [adapter(next), adapter(token)].map(other => accepts(other, receiver.deliveries[4])),
    [true, false]
  );

  assert.deepEqual(
    receiver
      .events()
      .map(event => [event.eventType, event.payload.object_kind, event.payload.object_attributes.title])
      .sort(),
    ['second', 'third', title].map(title => ['gitlab.issue', 'issue', title])
  );

  // GitLab replaces an email address when it resends, so the body of a push no longer matches the event that was stored: refused, not repeated.
  const pushes = await webhookReceiver(gitlab.host, adapter(next, [], 'gitlab.push'));
  t.after(pushes.close);
  const pushed = await subscribe('push_events', { signing_token: next }, pushes.url);
  pushes.faults.push('answer lost');
  await api('POST', project + '/repository/commits', { branch: 'main', commit_message: 'first', actions: [{ action: 'create', file_path: 'README.md', content: 'first' }] });
  assert.equal(await resend(pushed, 'internal error'), 409);
  assert.equal(ids(pushes.deliveries).size, 1);
  assert.deepEqual(
    pushes.deliveries.map(({ body }) => JSON.parse(body).commits[0].author.email.replace(/^.+@example\.com$/, 'an address')),
    ['an address', '[REDACTED]']
  );
  assert.equal(pushes.events().length, 1);

  // Hooks with a token that the receiver does not have, and with none at all.
  const strangers = [await subscribe('issues_events', { signing_token: signingKey() }), await subscribe('issues_events', {})];
  await open('fourth');
  await received(receiver, 8);
  assert.deepEqual(statuses(receiver).slice(5).sort(), [202, 401, 401]);
  for (const stranger of strangers) assert.equal(await resend(stranger, '401'), 401);
  assert.equal(receiver.events().length, 4);
});

test('Sentry delivers to its adapter, and repeats a delivery only for a published integration', options('sentry', 10), async t => {
  const sentry = await startSentry();
  t.after(sentry.close);
  const { api } = sentry,
    organization = '/organizations/sentry',
    installations = organization + '/sentry-app-installations/',
    adapter = (installationId, secret, ...previousSecrets) => createSentryWebhookAdapter({ identity: source, agentId: 'agent', installationId, secret, previousSecrets }),
    names = receiver => receiver.events().map(event => event.eventType),
    /** An integration that hears of issues, errors and comments, and its receiver, which does not know the installation yet. */
    integrate = async (name, isInternal) => {
      const receiver = await webhookReceiver(sentry.host);
      t.after(receiver.close);
      const webhooks = { webhookUrl: receiver.url, events: ['issue', 'error', 'comment'], scopes: ['event:read'], isAlertable: true, verifyInstall: false },
        { slug } = await api('POST', '/sentry-apps/', { name, organization: 'sentry', author: 'test', isInternal, ...webhooks }),
        secret = await sentry.secret(slug);
      receiver.adapter = adapter('another-installation', secret);
      return { receiver, slug, secret };
    };

  // An integration of one's own, and a published one of a vendor, which has to be installed. The signature of that event is right, but the
  // receiver expects another installation.
  const own = await integrate('Own', true),
    vendor = await integrate('Vendor', false);
  own.receiver.adapter = adapter((await api('GET', installations)).find(({ app }) => app.slug === own.slug).uuid, own.secret);
  await sentry.publish(vendor.slug);
  const { uuid } = await api('POST', installations, { slug: vendor.slug });
  await received(vendor.receiver, 1);
  assert.deepEqual(statuses(vendor.receiver), [401]);
  assert.deepEqual(
    [vendor.secret, own.secret].map(secret => accepts(adapter(uuid, secret), vendor.receiver.deliveries[0])),
    [true, false]
  );
  vendor.receiver.adapter = adapter(uuid, vendor.secret);

  // One error is three events: the error, a new issue, and an alert that watches for errors.
  const conditions = [{ id: 'sentry.rules.conditions.every_event.EveryEventCondition' }],
    actions = [{ id: 'sentry.rules.actions.notify_event_service.NotifyEventServiceAction', service: own.slug }],
    title = 'żółć ✓ <b>&amp;</b>';
  await api('POST', '/projects/sentry/internal/rules/', { name: 'Every error', actionMatch: 'all', filterMatch: 'all', frequency: 5, conditions, actions });
  await sentry.error(title);
  await received(own.receiver, 3);
  await received(vendor.receiver, 3);
  assert.deepEqual(names(own.receiver).sort(), ['sentry.error.created', 'sentry.event_alert.triggered', 'sentry.issue.created']);

  // Both receivers turn an event away. Only the published integration hears of it again: the same body in a request of another ID.
  const { id } = own.receiver.events().find(event => event.eventType === 'sentry.issue.created').payload.data.issue,
    change = (method, path, body) => api(method, `/issues/${id}/${path}`, body);
  for (const { receiver } of [own, vendor]) receiver.faults.push('unavailable');
  await change('PUT', '', { status: 'resolved' });
  await received(vendor.receiver, 5);
  const [away, again] = vendor.receiver.deliveries.slice(3);
  assert.deepEqual([away.status, again.status, away.body.equals(again.body)], [503, 202, true]);
  assert.notEqual(away.headers['request-id'], again.headers['request-id']);
  assert.deepEqual(statuses(own.receiver), [202, 202, 202, 503]);

  // The event is stored, but the answer is lost. The next attempt is recognised, so the event starts one run.
  vendor.receiver.faults.push('answer lost');
  await change('PUT', '', { status: 'unresolved' });
  await received(vendor.receiver, 7);
  assert.deepEqual(statuses(vendor.receiver).slice(5), [202, 200]);

  // Sentry builds the body anew for every attempt. When the issue has changed in the meantime, the next attempt is another event.
  vendor.receiver.faults.push('answer lost');
  await change('PUT', '', { status: 'ignored' });
  await received(vendor.receiver, 8);
  const comment = await change('POST', 'comments/', { text: title });
  await received(vendor.receiver, 10);
  assert.deepEqual(statuses(vendor.receiver).slice(7), [202, 202, 202]);
  assert.equal(names(vendor.receiver).filter(name => name === 'sentry.issue.ignored').length, 2);

  // Sentry makes up a new client secret and signs with it at once. Until the receiver has it, events are refused.
  const { clientSecret } = await api('POST', `/sentry-apps/${vendor.slug}/rotate-secret/`);
  await change('PUT', `comments/${comment.id}/`, { text: 'changed' });
  await received(vendor.receiver, 11);
  vendor.receiver.adapter = adapter(uuid, clientSecret, vendor.secret);
  await change('DELETE', `comments/${comment.id}/`);
  await received(vendor.receiver, 12);
  assert.deepEqual(statuses(vendor.receiver).slice(10), [401, 202]);
  assert.ok(accepts(vendor.receiver.adapter, again), 'an attempt that was signed before the change is still accepted');

  await api('POST', `${organization}/members/me/teams/sentry/`);
  await change('PUT', '', { assignedTo: 'admin@example.com' });
  await api('DELETE', `/sentry-app-installations/${uuid}/`);
  await received(vendor.receiver, 14);
  await received(own.receiver, 10);

  // Every event has the name that Sentry gives it in the headers, which are not signed, and the payload that it sent.
  for (const { receiver } of [own, vendor]) {
    const events = new Map(receiver.events().map(event => [event.eventId, event]));
    for (const { status, headers, body } of receiver.deliveries.filter(({ status }) => status < 300)) {
      const event = events.get('sha256:' + createHash('sha256').update(body).digest('hex'));
      assert.deepEqual([status, event.eventType, event.payload], [status, `sentry.${headers['sentry-hook-resource']}.${event.payload.action}`, JSON.parse(body)]);
    }
  }
  assert.deepEqual([...new Set([...names(own.receiver), ...names(vendor.receiver)])].sort(), [
    ...['sentry.comment.created', 'sentry.comment.deleted', 'sentry.comment.updated', 'sentry.error.created', 'sentry.event_alert.triggered', 'sentry.installation.deleted'],
    ...['sentry.issue.assigned', 'sentry.issue.created', 'sentry.issue.ignored', 'sentry.issue.resolved', 'sentry.issue.unresolved']
  ]);
  assert.deepEqual(statuses(vendor.receiver).slice(0, 5), [401, 202, 202, 503, 202], 'Sentry does not repeat an event that was refused');
});
