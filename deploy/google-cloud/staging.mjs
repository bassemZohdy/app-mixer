// The staging environment on Google Cloud. docs/staging-google-cloud.md explains every command and what it costs.
// `access` is run once by the owner of the project, and creates nothing that costs money. `up` creates what does, `down` deletes it again.
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'app-mixer-staging',
  region = 'us-central1',
  zone = 'us-central1-a',
  // The id of bassemZohdy/app-mixer. Unlike its name, nobody else can take it over.
  repositoryId = '1436698391',
  environment = 'staging',
  budget = 50;
const nodes = 'app-mixer-staging-nodes',
  pool = 'github',
  provider = 'app-mixer',
  account = (id, project) => `${id}@${project}.iam.gserviceaccount.com`,
  poolPath = number => `projects/${number}/locations/global/workloadIdentityPools/${pool}`;

/** One step is a title, the gcloud arguments, and optionally the arguments that print something when the step is already done. */
export function accessSteps({ project, number, billingAccount }) {
  const at = `--project=${project}`,
    deployer = account(name, project),
    role = (member, role) => ({
      title: `${member.split('@')[0]}: ${role}`,
      run: ['projects', 'add-iam-policy-binding', project, `--member=serviceAccount:${member}`, `--role=${role}`, '--condition=None', '--format=none']
    });
  return [
    {
      title: 'Turn on the services',
      run: [
        'services',
        'enable',
        ...['artifactregistry', 'billingbudgets', 'compute', 'container', 'iam', 'iamcredentials', 'servicenetworking', 'sqladmin', 'sts'].map(service => service + '.googleapis.com'),
        at
      ]
    },
    ...[
      [name, 'app-mixer staging: used by the GitHub workflow'],
      [nodes, 'app-mixer staging: used by the cluster nodes']
    ].map(([id, title]) => ({
      title: `Account ${id}`,
      done: ['iam', 'service-accounts', 'describe', account(id, project), at, '--format=value(email)'],
      run: ['iam', 'service-accounts', 'create', id, `--display-name=${title}`, at]
    })),
    ...['container.admin', 'cloudsql.admin', 'artifactregistry.admin', 'compute.networkAdmin'].map(id => role(deployer, 'roles/' + id)),
    ...['container.defaultNodeServiceAccount', 'artifactregistry.reader'].map(id => role(account(nodes, project), 'roles/' + id)),
    {
      title: 'The workflow may start nodes that use the account of the nodes',
      run: [...['iam', 'service-accounts', 'add-iam-policy-binding', account(nodes, project), `--member=serviceAccount:${deployer}`], ...['--role=roles/iam.serviceAccountUser', at, '--format=none']]
    },
    {
      title: 'Identity pool for GitHub',
      done: ['iam', 'workload-identity-pools', 'describe', pool, '--location=global', at, '--format=value(name)'],
      run: ['iam', 'workload-identity-pools', 'create', pool, '--location=global', '--display-name=GitHub', at]
    },
    {
      title: `Only jobs of this repository in its ${environment} environment may sign in`,
      done: ['iam', 'workload-identity-pools', 'providers', 'describe', provider, `--workload-identity-pool=${pool}`, '--location=global', at, '--format=value(name)'],
      run: [
        ...['iam', 'workload-identity-pools', 'providers', 'create-oidc', provider, `--workload-identity-pool=${pool}`, '--location=global', at],
        '--issuer-uri=https://token.actions.githubusercontent.com',
        '--attribute-mapping=google.subject=assertion.sub,attribute.repository_id=assertion.repository_id',
        `--attribute-condition=assertion.repository_id == '${repositoryId}' && assertion.environment == '${environment}'`
      ]
    },
    {
      title: 'Those jobs act as the account of the workflow',
      run: [
        ...['iam', 'service-accounts', 'add-iam-policy-binding', deployer, '--role=roles/iam.workloadIdentityUser', at, '--format=none'],
        `--member=principalSet://iam.googleapis.com/${poolPath(number)}/attribute.repository_id/${repositoryId}`
      ]
    },
    {
      title: `An email at 50, 90 and 100 % of ${budget} a month, counted before credits`,
      done: ['billing', 'budgets', 'list', `--billing-account=${billingAccount}`, `--filter=displayName=${name}`, '--format=value(name)', `--billing-project=${project}`],
      run: [
        ...['billing', 'budgets', 'create', `--billing-account=${billingAccount}`, `--display-name=${name}`, `--budget-amount=${budget}`],
        ...[`--filter-projects=projects/${project}`, '--credit-types-treatment=exclude-all-credits', `--billing-project=${project}`],
        ...['0.5', '0.9', '1.0'].map(percent => `--threshold-rule=percent=${percent}`)
      ]
    }
  ];
}

/** What costs money. The address range and the network connection are free, and `down` leaves them. */
export function upSteps({ project }) {
  const at = `--project=${project}`;
  return [
    {
      title: 'Image registry',
      done: ['artifacts', 'repositories', 'describe', name, `--location=${region}`, at, '--format=value(name)'],
      run: ['artifacts', 'repositories', 'create', name, '--repository-format=docker', `--location=${region}`, at]
    },
    {
      title: 'Address range for the database',
      done: ['compute', 'addresses', 'describe', name, '--global', at, '--format=value(name)'],
      run: ['compute', 'addresses', 'create', name, '--global', '--purpose=VPC_PEERING', '--prefix-length=20', '--network=default', at]
    },
    {
      title: 'Private connection to the database network',
      done: ['services', 'vpc-peerings', 'list', '--network=default', at, '--format=value(peering)'],
      run: ['services', 'vpc-peerings', 'connect', '--service=servicenetworking.googleapis.com', `--ranges=${name}`, '--network=default', at]
    },
    {
      title: 'Cluster: three e2-medium nodes, network policies enforced',
      done: ['container', 'clusters', 'describe', name, `--zone=${zone}`, at, '--format=value(name)'],
      run: [
        ...['container', 'clusters', 'create', name, `--zone=${zone}`, at, '--num-nodes=3', '--machine-type=e2-medium', '--disk-type=pd-standard', '--disk-size=30'],
        ...['--release-channel=regular', '--enable-ip-alias', '--enable-dataplane-v2', '--enable-dns-access', '--enable-shielded-nodes'],
        ...[`--service-account=${account(nodes, project)}`, `--workload-pool=${project}.svc.id.goog`]
      ]
    },
    {
      title: 'PostgreSQL 17 with a synchronous standby in another zone, reachable only from inside the network',
      done: ['sql', 'instances', 'describe', name, at, '--format=value(name)'],
      run: [
        ...['sql', 'instances', 'create', name, at, `--region=${region}`, '--database-version=POSTGRES_17', '--edition=enterprise', '--tier=db-g1-small'],
        ...['--availability-type=REGIONAL', '--backup', '--enable-point-in-time-recovery', '--storage-type=SSD', '--storage-size=10', '--no-storage-auto-increase'],
        ...['--no-assign-ip', `--network=projects/${project}/global/networks/default`, '--ssl-mode=ENCRYPTED_ONLY'],
        ...['--no-deletion-protection', '--no-final-backup', '--no-retain-backups-on-delete']
      ]
    }
  ];
}

export function downSteps({ project }) {
  const quiet = [`--project=${project}`, '--quiet'],
    exists = Object.fromEntries(upSteps({ project }).map(step => [step.run[0], step.done]));
  return [
    { title: 'Cluster', needs: exists.container, run: ['container', 'clusters', 'delete', name, `--zone=${zone}`, ...quiet] },
    { title: 'Database, with its backups', needs: exists.sql, run: ['sql', 'instances', 'delete', name, ...quiet] },
    { title: 'Image registry, with its images', needs: exists.artifacts, run: ['artifacts', 'repositories', 'delete', name, `--location=${region}`, ...quiet] }
  ];
}

/** Everything in the project that costs money, also what a deleted cluster can leave behind: its disks and load balancers. */
export function statusSteps({ project }) {
  const list = (title, ...args) => ({ title, run: [...args, 'list', `--project=${project}`] });
  return [
    list('Clusters', 'container', 'clusters'),
    list('Databases', 'sql', 'instances'),
    list('Machines', 'compute', 'instances'),
    list('Disks', 'compute', 'disks'),
    list('Load balancers', 'compute', 'forwarding-rules'),
    list('Image registries', 'artifacts', 'repositories')
  ];
}

/** Signs in with the short-lived token that GitHub gives this job. The file holds the request for it, and no Google key. */
export function loginSteps({ project, number, tokenUrl, token, file }) {
  const audience = encodeURIComponent(`https://iam.googleapis.com/${poolPath(number)}/providers/${provider}`);
  return [
    {
      title: 'Describe where the token comes from',
      run: [
        ...['iam', 'workload-identity-pools', 'create-cred-config', `${poolPath(number)}/providers/${provider}`, `--service-account=${account(name, project)}`],
        ...[`--credential-source-url=${tokenUrl}&audience=${audience}`, `--credential-source-headers=Authorization=Bearer ${token}`],
        ...['--credential-source-type=json', '--credential-source-field-name=value', `--output-file=${file}`]
      ]
    },
    { title: 'Sign in', run: ['auth', 'login', `--cred-file=${file}`, '--quiet'] }
  ];
}

const gcloud = (args, options = {}) => spawnSync('gcloud', args, { encoding: 'utf8', shell: process.platform === 'win32', ...options });
function output(args) {
  const result = gcloud(args);
  if (result.error) throw Error('gcloud is not installed: run this in the Google Cloud Shell');
  return result.status === 0 ? result.stdout.trim() : '';
}
function perform(steps, log = console.log) {
  for (const step of steps) {
    if (step.done && output(step.done)) {
      log(`- ${step.title}: already there`);
      continue;
    }
    if (step.needs && !output(step.needs)) {
      log(`- ${step.title}: nothing to delete`);
      continue;
    }
    log(`- ${step.title}`);
    const result = gcloud(step.run, { stdio: ['ignore', 'inherit', 'inherit'] });
    if (result.status !== 0) throw Error(`This step failed: ${step.title}. After repairing the cause, run the same command again; it skips what is there.`);
  }
}

/** Every command, with values that belong to nobody. */
export function allCommands(directory) {
  const project = 'app-mixer-no-such-project',
    values = { project, number: '1', billingAccount: '000000-000000-000000', tokenUrl: 'https://127.0.0.1/?a=b', token: 'none', file: join(directory, 'credentials.json') };
  return [...accessSteps(values), ...upSteps(values), ...downSteps(values), ...statusSteps(values), ...loginSteps(values)].flatMap(step => [step.done, step.run].filter(Boolean));
}

/** Has the installed gcloud read the commands without being signed in, four at a time. Returns the ones whose arguments it refuses. */
export async function refusedCommands(commands) {
  const config = mkdtempSync(join(tmpdir(), 'app-mixer-gcloud-')),
    env = { ...process.env, CLOUDSDK_CONFIG: config, CLOUDSDK_CORE_DISABLE_PROMPTS: '1' },
    queue = [...(commands ?? allCommands(config))],
    refused = [];
  const read = args =>
    new Promise((resolve, reject) =>
      execFile('gcloud', args, { env, timeout: 60000, encoding: 'utf8', shell: process.platform === 'win32' }, (error, stdout, stderr) =>
        error?.code === 'ENOENT' || error?.killed ? reject(error) : resolve({ code: error?.code ?? 0, stderr })
      )
    );
  try {
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let args; (args = queue.shift());) {
          const { code, stderr } = await read(args);
          // gcloud reads the arguments first, and exits with 2 if it refuses them. Otherwise it goes on, and fails because nobody is signed in.
          if (code === 2) refused.push(`gcloud ${args.join(' ')}\n${stderr.trim()}`);
        }
      })
    );
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
  return refused;
}

async function main([command, project = process.env.GOOGLE_PROJECT]) {
  if (command === 'verify') {
    const refused = await refusedCommands();
    if (refused.length) throw Error('gcloud refuses these commands:\n' + refused.join('\n'));
    console.log('gcloud accepts every command');
    return;
  }
  if (!['access', 'login', 'up', 'status', 'down'].includes(command) || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? ''))
    throw Error('Usage: node deploy/google-cloud/staging.mjs access|login|up|status|down <project id>, or: verify');
  if (command === 'login') {
    const { GOOGLE_PROJECT_NUMBER: number, ACTIONS_ID_TOKEN_REQUEST_URL: tokenUrl, ACTIONS_ID_TOKEN_REQUEST_TOKEN: token, RUNNER_TEMP: temp } = process.env;
    if (!/^\d+$/.test(number ?? '') || !tokenUrl || !token || !temp) throw Error('login runs only in the workflow google-staging.yml, with GOOGLE_PROJECT_NUMBER set');
    perform(loginSteps({ project, number, tokenUrl, token, file: join(temp, 'google-credentials.json') }));
    return;
  }
  if (command === 'access') {
    const number = output(['projects', 'describe', project, '--format=value(projectNumber)']);
    if (!number) throw Error(`The project ${project} does not exist, or you have no access to it.`);
    const billingAccount = output(['billing', 'projects', 'describe', project, '--format=value(billingAccountName)']).replace('billingAccounts/', '');
    if (!billingAccount) throw Error(`The project ${project} has no billing account. Link one first: https://console.cloud.google.com/billing/projects`);
    perform(accessSteps({ project, number, billingAccount }));
    console.log(`\nDone. Save these two variables in the ${environment} environment on GitHub (they are not secret):\n  GOOGLE_PROJECT = ${project}\n  GOOGLE_PROJECT_NUMBER = ${number}`);
    return;
  }
  perform({ up: upSteps, status: statusSteps, down: downSteps }[command]({ project }));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
