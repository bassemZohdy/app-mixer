import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessSteps, downSteps, environment, repositoryId, upSteps } from '../../../deploy/google-cloud/staging.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url)),
  script = join(root, 'deploy/google-cloud/staging.mjs'),
  project = 'app-mixer-test',
  runs = steps => steps.map(step => step.run.join(' '));

test('the access that the owner sets up creates nothing that costs money', () => {
  const commands = runs(accessSteps({ project, number: '42', billingAccount: 'A-B-C' }));
  for (const command of commands) assert.match(command, /^(services enable|iam (service-accounts|workload-identity-pools) |projects add-iam-policy-binding|billing budgets create)/);
  assert.ok(!commands.some(command => /roles\/(owner|editor)|keys create/.test(command)), 'no broad role and no key');
  assert.match(commands.at(-1), /--credit-types-treatment=exclude-all-credits/, 'the budget also warns while a free credit pays');
});

test('only a job of this repository in the approved environment can sign in, and only such a job asks for a token', () => {
  const commands = runs(accessSteps({ project, number: '42', billingAccount: 'A-B-C' })),
    workflow = readFileSync(join(root, '.github/workflows/google-staging.yml'), 'utf8').replaceAll('\r\n', '\n'),
    [before, staging] = workflow.split('\n  staging:\n');
  assert.ok(commands.some(command => command.endsWith(`--attribute-condition=assertion.repository_id == '${repositoryId}' && assertion.environment == '${environment}'`)));
  assert.ok(commands.some(command => command.endsWith(`/projects/42/locations/global/workloadIdentityPools/github/attribute.repository_id/${repositoryId}`)));
  assert.ok(staging.includes(`\n    environment: ${environment}\n`));
  assert.match(staging, /^ {4}if: github\.event_name == 'workflow_dispatch'$/m);
  assert.match(staging, /^ {6}id-token: write$/m);
  assert.ok(!before.includes('id-token'), 'the job that runs on pull requests gets no token');
  assert.ok(!workflow.includes('secrets.'), 'no stored key');
});

test('down deletes everything up creates that costs money', () => {
  const free = /^(compute addresses|services vpc-peerings)/,
    created = runs(upSteps({ project })).filter(command => !free.test(command)),
    group = command => command.split(' ').slice(0, 2).join(' ');
  assert.equal(created.length, 3);
  assert.deepEqual(runs(downSteps({ project })).map(group).sort(), created.map(group).sort());
});

// A gcloud that keeps what it creates in a file, and can fail at one command.
const fake = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs'), args = process.argv.slice(2), text = args.join(' '), file = process.env.FAKE_STATE;
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}, verb = args.findIndex(value => ['create', 'create-oidc', 'connect', 'delete', 'describe', 'list'].includes(value)), kind = args.slice(0, verb).join(' ');
appendFileSync(process.env.FAKE_LOG, text + '\\n');
if (process.env.FAKE_FAIL && text.startsWith(process.env.FAKE_FAIL)) process.exit(1);
if (text.startsWith('projects describe')) console.log('42');
else if (text.startsWith('billing projects describe')) console.log('billingAccounts/A-B-C');
else if (['describe', 'list'].includes(args[verb])) { const found = Object.keys(state).filter(key => key.startsWith(kind + ' ') && (args[verb] === 'list' || key.includes(args[verb + 1].split('@')[0]))); if (found.length) console.log(found.join('\\n')); else if (args[verb] === 'describe') process.exit(1); }
else if (args[verb] === 'delete') { for (const key of Object.keys(state)) if (key.startsWith(kind + ' ')) delete state[key]; writeFileSync(file, JSON.stringify(state)); }
else if (verb >= 0) { state[kind + ' ' + args[verb + 1]] = true; writeFileSync(file, JSON.stringify(state)); }
`;
test('every command can be repeated after a failure, and down leaves nothing that costs money', { skip: process.platform === 'win32' && 'the stand-in for gcloud is a script with a shebang' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'app-mixer-google-staging-')),
    log = join(directory, 'log'),
    state = join(directory, 'state.json');
  const run = (command, fail = '') => {
    rmSync(log, { force: true });
    const result = spawnSync(process.execPath, [script, command, project], {
        encoding: 'utf8',
        env: { ...process.env, PATH: directory + delimiter + process.env.PATH, FAKE_LOG: log, FAKE_STATE: state, FAKE_FAIL: fail }
      }),
      calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { ...result, changes: calls.filter(call => /^[a-z -]*\b(create|create-oidc|connect|delete) /.test(call)) };
  };
  try {
    writeFileSync(join(directory, 'gcloud'), fake);
    chmodSync(join(directory, 'gcloud'), 0o755);
    const access = run('access');
    assert.equal(access.status, 0, access.stderr);
    assert.match(access.stdout, /GOOGLE_PROJECT = app-mixer-test\n {2}GOOGLE_PROJECT_NUMBER = 42/);
    assert.equal(access.changes.length, 5);
    assert.deepEqual(run('access').changes, [], 'a second run creates nothing again');

    const failed = run('up', 'sql instances create');
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /^This step failed: PostgreSQL 17/);
    const repeated = run('up');
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.deepEqual(
      repeated.changes.map(call => call.split(' ').slice(0, 3).join(' ')),
      ['sql instances create'],
      'only the missing part is created'
    );
    assert.equal(run('down').changes.length, 3);
    assert.deepEqual(
      Object.keys(JSON.parse(readFileSync(state, 'utf8'))).filter(key => /^(container|sql|artifacts)/.test(key)),
      []
    );
    assert.deepEqual(run('down').changes, [], 'nothing left to delete');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a project id that could be read as another argument is refused', () => {
  for (const id of ['--quiet', 'UPPER', 'a b', ''])
    assert.match(spawnSync(process.execPath, [script, 'down', id], { encoding: 'utf8', env: { ...process.env, GOOGLE_PROJECT: '' } }).stderr, /^Usage: /);
});
