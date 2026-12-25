// Runs an online migration and stands still in its middle, or in its last transaction, until it is killed.
import { renameSync, writeFileSync } from 'node:fs';
import { SqliteDataProvider } from '../../dist/index.js';
const [path, barrier, phase] = process.argv.slice(2),
  provider = new SqliteDataProvider(path);
const hold = () => {
  // The test reads the file as soon as it exists, so it must never exist without its text.
  writeFileSync(barrier + '.new', phase);
  renameSync(barrier + '.new', barrier);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
if (phase === 'switch') {
  provider.db.function('test_migration_barrier', () => {
    hold();
    return 0;
  });
  provider.db.exec('CREATE TRIGGER test_migration_crash BEFORE INSERT ON business_schema_migration_audit BEGIN SELECT test_migration_barrier(); END');
}
let calls = 0;
await provider.migrateOnline({ tenantId: 'tenant', applicationId: 'app' }, 'people', {
  fromVersion: 0,
  transform: value => {
    if (phase === 'prepare' && ++calls === 300) hold();
    return { fullName: value.name };
  },
  validate: value => typeof value.fullName === 'string',
  evidence: { principalId: 'operator', reference: 'killed', observedAt: 1 }
});
throw Error('Expected process termination');
