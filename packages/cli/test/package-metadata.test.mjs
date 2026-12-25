import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../../', import.meta.url)),
  packages = ['core', 'web', 'cli', 'agent', 'native'];
const manifest = name => JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));

test('every package declares its license, repository directory and published files', () => {
  for (const name of packages) {
    const json = manifest(name);
    assert.equal(json.license, 'Apache-2.0', name);
    assert.equal(json.repository?.url, 'git+https://github.com/bassemZohdy/app-mixer.git', name);
    assert.equal(json.repository?.directory, 'packages/' + name, name);
    assert.ok(Array.isArray(json.files) && json.files.includes('dist'), name + ' publishes dist');
    assert.ok(!json.files.includes('src') && !json.files.includes('test'), name + ' does not publish sources or tests');
  }
  for (const name of ['core', 'web', 'agent', 'native']) assert.equal(manifest(name).types, 'dist/index.d.ts', name);
});

test('workspace dependencies use one exact version everywhere', () => {
  const versions = new Map(packages.map(name => [manifest(name).name, manifest(name).version]));
  for (const name of packages)
    for (const [dependency, range] of Object.entries(manifest(name).dependencies ?? {}))
      if (versions.has(dependency)) assert.equal(range, versions.get(dependency), `${name} depends on ${dependency} with ${range}`);
});

test('npm pack contains the built output and templates but no sources or tests', { timeout: 120000 }, () => {
  const expected = {
    core: ['dist/index.js', 'dist/index.d.ts'],
    web: ['dist/index.js', 'catalog/v1/catalog.json'],
    cli: ['dist/index.js', 'templates/data-editor.mjs'],
    agent: ['dist/index.js'],
    native: ['dist/index.js']
  };
  for (const name of packages) {
    const run = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: join(root, 'packages', name), encoding: 'utf8', shell: process.platform === 'win32' });
    assert.equal(run.status, 0, name + ': ' + run.stderr);
    const report = JSON.parse(run.stdout),
      entry = Array.isArray(report) ? report[0] : Object.values(report)[0],
      paths = entry.files.map(file => file.path); // npm 12 keys the report by package name, older versions return an array
    for (const path of expected[name]) assert.ok(paths.includes(path), `${name} ships ${path}`);
    assert.ok(!paths.some(path => /^(src|test|node_modules|device-test)\//.test(path)), `${name} ships no sources, tests or dependencies`);
  }
});

// TASK-002.1.6: one Node floor everywhere, and the dependency generations the suite is verified with.
test('TASK-002.1.6 the Node floor is 22.22.2 in engines, README, CONTRIBUTING, the CI matrix and no older Docker base image', () => {
  const text = path => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n'),
    floor = '22.22.2';
  assert.equal(JSON.parse(text('package.json')).engines.node, '>=' + floor);
  assert.ok(text('README.md').includes('Requires Node.js ' + floor + '+'), 'README');
  assert.ok(text('CONTRIBUTING.md').includes('Use Node ' + floor + ' or later'), 'CONTRIBUTING');
  assert.ok(text('.github/workflows/ci.yml').includes("node: ['" + floor + "', 22, 24]"), 'CI matrix');
  for (const workflow of ['kubernetes.yml', 'kubernetes-node-recovery.yml']) assert.ok(text('.github/workflows/' + workflow).includes("node-version: '" + floor + "'"), workflow);
  for (const file of ['Dockerfile.data-plane', 'Dockerfile.local', 'deploy/kubernetes/test-support/agent-recovery/Dockerfile']) {
    const bases = text(file)
      .split('\n')
      .filter(line => line.startsWith('FROM node:'));
    assert.ok(bases.length > 0, file + ' has a Node base image');
    for (const line of bases) {
      const version = /^FROM node:(\d+\.\d+\.\d+)-bookworm-slim@sha256:[a-f0-9]{64}( AS \w+)?$/.exec(line)?.[1];
      assert.ok(version, file + ': ' + line);
      // A security rebuild may run a newer patch than the floor; it must never be older.
      assert.ok(version.localeCompare(floor, undefined, { numeric: true }) >= 0, file + ' base image is at least ' + floor + ': ' + line);
    }
  }
});

// Every update moves the exact versions, so they are not repeated here: a test that names them fails each dependency pull request until someone edits it.
function sharedVersion(manifests, dependency) {
  const declared = Object.entries(manifests).map(([name, value]) => [name, { ...value.devDependencies, ...value.dependencies }[dependency]]);
  const missing = declared.filter(([, version]) => version === undefined).map(([name]) => name);
  assert.deepEqual(missing, [], dependency + ' is declared by every package that uses it');
  assert.equal(new Set(declared.map(([, version]) => version)).size, 1, dependency + ' has one version: ' + declared.map(item => item.join(' ')).join(', '));
  return declared[0][1];
}

test('TASK-002.1.6 jsdom 31 and OpenTelemetry API 1.10 are declared by every package that uses them', () => {
  const of = (dependency, ...names) => sharedVersion(Object.fromEntries(names.map(name => [name, manifest(name)])), dependency);
  assert.match(of('jsdom', 'web', 'cli', 'agent'), /^\^31\.\d+\.\d+$/);
  assert.match(of('@opentelemetry/api', 'core', 'agent'), /^1\.10\.\d+$/);
  for (const dependency of ['@opentelemetry/context-async-hooks', '@opentelemetry/core', '@opentelemetry/sdk-trace']) assert.match(of(dependency, 'core', 'cli', 'agent'), /^3\.\d+\.\d+$/);
});

test('FIX-059 a shared dependency that one package lacks or declares in another version is reported', () => {
  const both = { web: { dependencies: { jsdom: '^31.0.1' } }, cli: { devDependencies: { jsdom: '^31.0.1' } } };
  assert.equal(sharedVersion(both, 'jsdom'), '^31.0.1');
  assert.throws(() => sharedVersion({ ...both, agent: {} }, 'jsdom'), /jsdom is declared by every package that uses it/);
  assert.throws(() => sharedVersion({ ...both, agent: { dependencies: { jsdom: '^31.3.0' } } }, 'jsdom'), /jsdom has one version: web \^31\.0\.1, cli \^31\.0\.1, agent \^31\.3\.0/);
});

// TASK-014: JSON.parse keeps the last of a repeated key, so a duplicate hides in a manifest unless the text is scanned.
function repeatedKeys(text) {
  const repeats = [],
    stack = [];
  let index = 0;
  const string = () => {
    let end = index + 1;
    while (text[end] !== '"') {
      if (text[end] === String.fromCharCode(92)) end++;
      end++;
    }
    const value = JSON.parse(text.slice(index, end + 1));
    index = end + 1;
    return value;
  };
  while (index < text.length) {
    const character = text[index];
    if (character === '{') {
      stack.push({ keys: new Set(), expectKey: true });
      index++;
    } else if (character === '[') {
      stack.push({ array: true });
      index++;
    } else if (character === '}' || character === ']') {
      stack.pop();
      index++;
    } else if (character === '"') {
      const top = stack.at(-1),
        value = string();
      if (top && !top.array && top.expectKey) {
        if (top.keys.has(value)) repeats.push(value);
        top.keys.add(value);
        top.expectKey = false;
      }
    } else {
      if (character === ',' && stack.at(-1) && !stack.at(-1).array) stack.at(-1).expectKey = true;
      index++;
    }
  }
  return repeats;
}

test('TASK-014 no manifest repeats a key, and the scan finds a repeat', () => {
  assert.deepEqual(repeatedKeys('{"a":1,"b":{"a":2,"c":[{"a":1,"a":2}]},"a":3}'), ['a', 'a']);
  assert.deepEqual(repeatedKeys('{"license":"MIT","name":"x","license":"MIT"}'), ['license']);
  const offenders = [];
  for (const path of ['package.json', ...packages.map(name => 'packages/' + name + '/package.json'), 'adapters/angular/package.json'])
    for (const key of repeatedKeys(readFileSync(join(root, path), 'utf8'))) offenders.push(path + ': ' + key);
  assert.deepEqual(offenders, [], 'repeated manifest keys');
});

test('TASK-014 CONTRIBUTING names the npm workspaces the root manifest declares', () => {
  const workspaces = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces,
    intro = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8').replaceAll('\r\n', '\n').split('\n')[2];
  const named = [...intro.matchAll(/`((?:packages|adapters)\/\*)`/g)].map(match => match[1]);
  assert.ok(named.length > 0, 'the introduction names the workspaces');
  for (const name of named) assert.ok(workspaces.includes(name), name + ' is a workspace in package.json, not a standalone directory');
});
