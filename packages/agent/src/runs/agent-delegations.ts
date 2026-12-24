import { DatabaseSync } from 'node:sqlite';
import { type AgentDelegation } from '../configured-runtime.js';
import { type AgentRunScope } from './durable-runs.js';
import { installSchema, openDatabase } from '@app-mixer/shared';
import { isIdentifier, isNonNegativeInteger } from '../validation.js';

type Actor = { tenantId: string; principalId: string };
type Access = 'issue' | 'read' | 'renew' | 'revoke' | 'verify' | 'history';
type RecordValue = { grant: AgentDelegation; revision: number; revoked: boolean };
type Options = {
  scope: AgentRunScope;
  runId: string;
  authorize: (actor: Actor, access: Access, grant: AgentDelegation, signal: AbortSignal) => boolean | Promise<boolean>;
  clock?: () => number;
  timeoutMs?: number;
  maxPending?: number;
};
const valid = isIdentifier;
const integer = isNonNegativeInteger;
/** A local, host-authorized grant registry bound to one tenant, agent and run. */
export class SqliteAgentDelegations {
  private readonly db: DatabaseSync;
  private readonly scope: AgentRunScope;
  private readonly runId: string;
  private readonly authorize: Options['authorize'];
  private readonly clock: () => number;
  private readonly timeoutMs?: number | undefined;
  private readonly maxPending?: number | undefined;
  private inFlight = 0;
  constructor(path: string, options: Options) {
    if (
      !options ||
      !options.scope ||
      !valid(options.scope.tenantId) ||
      !valid(options.scope.agentId) ||
      !valid(options.runId) ||
      typeof options.authorize !== 'function' ||
      (options.clock !== undefined && typeof options.clock !== 'function') ||
      (options.timeoutMs === undefined) !== (options.maxPending === undefined) ||
      (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 30000)) ||
      (options.maxPending !== undefined && (!Number.isSafeInteger(options.maxPending) || options.maxPending < 1 || options.maxPending > 100))
    )
      throw Error('Invalid delegation configuration');
    this.scope = { tenantId: options.scope.tenantId, agentId: options.scope.agentId };
    this.runId = options.runId;
    this.authorize = options.authorize;
    this.clock = options.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs;
    this.maxPending = options.maxPending;
    this.db = openDatabase(path);
    try {
      installSchema(this.db, () =>
        this.db.exec(`PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS agent_delegations (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,grant_id TEXT NOT NULL,principal_id TEXT NOT NULL,permission_version TEXT NOT NULL,
     expires_at INTEGER NOT NULL,revision INTEGER NOT NULL,revoked INTEGER NOT NULL,PRIMARY KEY(tenant_id,agent_id,run_id,grant_id));
   CREATE TABLE IF NOT EXISTS agent_delegation_events (event_id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,grant_id TEXT NOT NULL,revision INTEGER NOT 
     NULL,
     event TEXT NOT NULL,actor_id TEXT NOT NULL,principal_id TEXT NOT NULL,permission_version TEXT NOT NULL,expires_at INTEGER NOT NULL,event_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS delegation_events_scope_page ON agent_delegation_events(tenant_id,agent_id,run_id,grant_id,event_id);
   CREATE TRIGGER IF NOT EXISTS delegation_events_no_replace BEFORE INSERT ON agent_delegation_events WHEN NEW.event_id>0 AND EXISTS(SELECT 1 FROM agent_delegation_events WHERE event_id=NEW.event_id) 
     BEGIN SELECT RAISE(ABORT,'Delegation events are immutable'); END;
   CREATE TRIGGER IF NOT EXISTS delegation_events_no_update BEFORE UPDATE ON agent_delegation_events BEGIN SELECT RAISE(ABORT,'Delegation events are immutable'); END;
   CREATE TRIGGER IF NOT EXISTS delegation_events_no_delete BEFORE DELETE ON agent_delegation_events BEGIN SELECT RAISE(ABORT,'Delegation events are immutable'); END;`)
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    this.db.close();
  }
  isBoundTo(scope: AgentRunScope, runId: string): boolean {
    return !!scope && scope.tenantId === this.scope.tenantId && scope.agentId === this.scope.agentId && runId === this.runId;
  }
  private args(): [string, string, string] {
    return [this.scope.tenantId, this.scope.agentId, this.runId];
  }
  private now(): number {
    const now = this.clock();
    if (!integer(now)) throw Error('Invalid clock');
    return now;
  }
  private actor(actor: Actor): Actor {
    if (!actor || actor.tenantId !== this.scope.tenantId || !valid(actor.principalId)) throw Error('Invalid delegation actor');
    return { tenantId: actor.tenantId, principalId: actor.principalId };
  }
  private grant(grant: AgentDelegation): AgentDelegation {
    if (
      !grant ||
      grant.tenantId !== this.scope.tenantId ||
      grant.agentId !== this.scope.agentId ||
      grant.runId !== this.runId ||
      !valid(grant.grantId) ||
      !valid(grant.principalId) ||
      !valid(grant.permissionVersion) ||
      !integer(grant.expiresAt) ||
      (grant.revision !== undefined && (!integer(grant.revision) || grant.revision < 1))
    )
      throw Error('Invalid delegation');
    return {
      tenantId: grant.tenantId,
      agentId: grant.agentId,
      runId: grant.runId,
      grantId: grant.grantId,
      principalId: grant.principalId,
      permissionVersion: grant.permissionVersion,
      expiresAt: grant.expiresAt,
      ...(grant.revision === undefined ? {} : { revision: grant.revision })
    };
  }
  private async permit(actor: Actor, action: Access, grant: AgentDelegation, parentSignal?: AbortSignal): Promise<void> {
    if (parentSignal !== undefined && !(parentSignal instanceof AbortSignal)) throw Error('Invalid delegation signal');
    const controller = new AbortController(),
      signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
    if (signal.aborted) throw Error('Delegation authorization unavailable');
    if (this.timeoutMs === undefined && !parentSignal) {
      if ((await this.authorize({ ...actor }, action, { ...grant }, signal)) !== true) throw Error('Delegation access denied');
      return;
    }
    if (this.timeoutMs !== undefined) {
      if (this.inFlight >= this.maxPending!) throw Error('Delegation authorization unavailable');
      this.inFlight++;
    }
    const task = Promise.resolve().then(() => {
      if (signal.aborted) throw Error('Delegation authorization unavailable');
      return this.authorize({ ...actor }, action, { ...grant }, signal);
    });
    if (this.timeoutMs !== undefined)
      void task.then(
        () => {
          this.inFlight--;
        },
        () => {
          this.inFlight--;
        }
      );
    let timer: ReturnType<typeof setTimeout> | undefined,
      abort = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(Error('Delegation authorization unavailable'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    if (this.timeoutMs !== undefined) timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const result = await Promise.race([task, cancelled]);
      if (signal.aborted) throw Error('Delegation authorization unavailable');
      if (result !== true) throw Error('Delegation access denied');
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  private unknown(grantId: string): AgentDelegation {
    return { ...this.scope, runId: this.runId, grantId, principalId: 'unknown', permissionVersion: 'unknown', expiresAt: 0 };
  }
  private row(grantId: string): RecordValue | undefined {
    const row = this.db.prepare('SELECT * FROM agent_delegations WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=?').get(...this.args(), grantId);
    return row
      ? {
          grant: {
            ...this.scope,
            runId: this.runId,
            grantId,
            principalId: String(row.principal_id),
            permissionVersion: String(row.permission_version),
            expiresAt: Number(row.expires_at),
            revision: Number(row.revision)
          },
          revision: Number(row.revision),
          revoked: row.revoked === 1
        }
      : undefined;
  }
  private activeRun(now: number): number {
    const run = this.db.prepare('SELECT status,archived,deadline FROM agent_runs WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (!run || run.archived === 1 || ['succeeded', 'failed', 'cancelled'].includes(String(run.status)) || now >= Number(run.deadline)) throw Error('Delegation run unavailable');
    return Number(run.deadline);
  }
  private expiry(expiresAt: number, now: number): void {
    const deadline = this.activeRun(now);
    if (expiresAt <= now || expiresAt > deadline || expiresAt - now > 86400000) throw Error('Invalid delegation expiry');
  }
  private transaction<T>(callback: () => T, readOnly = false): T {
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private event(actor: Actor, record: RecordValue, event: string, now: number): void {
    const g = record.grant;
    this.db
      .prepare('INSERT INTO agent_delegation_events (tenant_id,agent_id,run_id,grant_id,revision,event,actor_id,principal_id,permission_version,expires_at,event_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(...this.args(), g.grantId, record.revision, event, actor.principalId, g.principalId, g.permissionVersion, g.expiresAt, now);
  }
  async issue(actor: Actor, grant: AgentDelegation, signal?: AbortSignal): Promise<RecordValue> {
    const who = this.actor(actor),
      g = this.grant(grant);
    if (g.revision !== undefined) throw Error('Invalid delegation');
    await this.permit(who, 'issue', g, signal);
    return this.transaction(() => {
      const now = this.now();
      this.expiry(g.expiresAt, now);
      if (this.row(g.grantId)) throw Error('Delegation already exists');
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM agent_delegations WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
      if (Number(count?.n) >= 1000) throw Error('Delegation quota exceeded');
      this.db.prepare('INSERT INTO agent_delegations VALUES (?,?,?,?,?,?,?,1,0)').run(...this.args(), g.grantId, g.principalId, g.permissionVersion, g.expiresAt);
      const result = this.row(g.grantId)!;
      this.event(who, result, 'issued', now);
      return result;
    });
  }
  async get(actor: Actor, grantId: string, signal?: AbortSignal): Promise<RecordValue | undefined> {
    const who = this.actor(actor);
    if (!valid(grantId)) throw Error('Invalid delegation');
    const before = this.row(grantId);
    await this.permit(who, 'read', before?.grant ?? this.unknown(grantId), signal);
    if (!before) return undefined;
    const after = this.row(grantId);
    if (!after || after.revision !== before.revision || after.revoked !== before.revoked) throw Error('Delegation changed');
    return after;
  }
  async renew(actor: Actor, grantId: string, revision: number, permissionVersion: string, expiresAt: number, signal?: AbortSignal): Promise<RecordValue> {
    const who = this.actor(actor);
    if (!valid(grantId) || !integer(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER || !valid(permissionVersion) || !integer(expiresAt)) throw Error('Invalid delegation renewal');
    const before = this.row(grantId);
    if (!before) {
      await this.permit(who, 'renew', this.unknown(grantId), signal);
      throw Error('Delegation not found');
    }
    const proposed = { ...before.grant, permissionVersion, expiresAt };
    await this.permit(who, 'renew', proposed, signal);
    return this.transaction(() => {
      const now = this.now(),
        current = this.row(grantId);
      if (!current || current.revision !== revision || before.revision !== revision) throw Error('Delegation revision conflict');
      if (current.revoked) throw Error('Delegation revoked');
      this.expiry(expiresAt, now);
      this.db
        .prepare('UPDATE agent_delegations SET permission_version=?,expires_at=?,revision=revision+1 WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=?')
        .run(permissionVersion, expiresAt, ...this.args(), grantId);
      const result = this.row(grantId)!;
      this.event(who, result, 'renewed', now);
      return result;
    });
  }
  async revoke(actor: Actor, grantId: string, revision: number, signal?: AbortSignal): Promise<RecordValue> {
    const who = this.actor(actor);
    if (!valid(grantId) || !integer(revision) || revision < 1) throw Error('Invalid delegation');
    const before = this.row(grantId);
    await this.permit(who, 'revoke', before?.grant ?? this.unknown(grantId), signal);
    if (!before) throw Error('Delegation not found');
    return this.transaction(() => {
      const now = this.now(),
        current = this.row(grantId);
      if (!current || current.revision !== revision || before.revision !== revision) throw Error('Delegation revision conflict');
      if (current.revoked) throw Error('Delegation revoked');
      this.db
        .prepare(
          revision === Number.MAX_SAFE_INTEGER
            ? 'UPDATE agent_delegations SET revoked=1 WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=?'
            : 'UPDATE agent_delegations SET revoked=1,revision=revision+1 WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=?'
        )
        .run(...this.args(), grantId);
      const result = this.row(grantId)!;
      this.event(who, result, 'revoked', now);
      return result;
    });
  }
  async verify(actor: Actor, grant: AgentDelegation, signal?: AbortSignal): Promise<boolean> {
    const who = this.actor(actor),
      g = this.grant(grant);
    await this.permit(who, 'verify', g, signal);
    const now = this.now();
    try {
      this.activeRun(now);
    } catch {
      return false;
    }
    const record = this.row(g.grantId);
    return (
      !!record &&
      !record.revoked &&
      g.revision === record.revision &&
      record.grant.principalId === g.principalId &&
      record.grant.permissionVersion === g.permissionVersion &&
      record.grant.expiresAt === g.expiresAt &&
      now < g.expiresAt
    );
  }
  async history(
    actor: Actor,
    grantId: string,
    signal?: AbortSignal
  ): Promise<{ revision: number; event: string; actorId: string; principalId: string; permissionVersion: string; expiresAt: number; at: number }[]> {
    const who = this.actor(actor);
    if (!valid(grantId)) throw Error('Invalid delegation');
    const before = this.row(grantId);
    await this.permit(who, 'history', before?.grant ?? this.unknown(grantId), signal);
    if (!before) throw Error('Delegation not found');
    return this.transaction(() => {
      const current = this.row(grantId);
      if (!current || current.revision !== before.revision || current.revoked !== before.revoked) throw Error('Delegation changed');
      return this.db
        .prepare(
          'SELECT revision,event,actor_id,principal_id,permission_version,expires_at,' +
            'event_at FROM agent_delegation_events WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=? ORDER BY ' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            'event_id'
        )
        .all(...this.args(), grantId)
        .map(r => ({
          revision: Number(r.revision),
          event: String(r.event),
          actorId: String(r.actor_id),
          principalId: String(r.principal_id),
          permissionVersion: String(r.permission_version),
          expiresAt: Number(r.expires_at),
          at: Number(r.event_at)
        }));
    }, true);
  }
  /** Bounded history, authorized against a stable grant revision before and after reading. */
  async historyPage(
    actor: Actor,
    grantId: string,
    options: { after?: number; limit?: number } = {},
    signal?: AbortSignal
  ): Promise<{ items: { id: number; revision: number; event: string; actorId: string; principalId: string; permissionVersion: string; expiresAt: number; at: number }[]; nextAfter?: number }> {
    const who = this.actor(actor),
      after = options?.after ?? 0,
      limit = options?.limit ?? 50;
    if (!valid(grantId) || !options || !integer(after) || !integer(limit) || limit < 1 || limit > 100) throw Error('Invalid delegation history');
    const before = this.row(grantId);
    await this.permit(who, 'history', before?.grant ?? this.unknown(grantId), signal);
    if (!before) throw Error('Delegation not found');
    const rows = this.transaction(() => {
      const current = this.row(grantId);
      if (!current || current.revision !== before.revision || current.revoked !== before.revoked) throw Error('Delegation changed');
      return this.db
        .prepare(
          'SELECT event_id,revision,event,actor_id,principal_id,permission_version,expires_at,' +
            'event_at FROM agent_delegation_events INDEXED BY delegation_events_scope_page WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=? AND event_id>? ORDER BY event_id LIMIT ' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '?'
        )
        .all(...this.args(), grantId, after, limit + 1);
    }, true);
    await this.permit(who, 'history', before.grant, signal);
    const current = this.row(grantId);
    if (!current || current.revision !== before.revision || current.revoked !== before.revoked) throw Error('Delegation changed');
    const items = rows.slice(0, limit).map(r => ({
      id: Number(r.event_id),
      revision: Number(r.revision),
      event: String(r.event),
      actorId: String(r.actor_id),
      principalId: String(r.principal_id),
      permissionVersion: String(r.permission_version),
      expiresAt: Number(r.expires_at),
      at: Number(r.event_at)
    }));
    let previous = after;
    for (const item of items) {
      if (
        !integer(item.id) ||
        item.id <= previous ||
        !integer(item.revision) ||
        item.revision < 1 ||
        !['issued', 'renewed', 'revoked'].includes(item.event) ||
        !valid(item.actorId) ||
        !valid(item.principalId) ||
        !valid(item.permissionVersion) ||
        !integer(item.expiresAt) ||
        !integer(item.at)
      )
        throw Error('Invalid delegation history');
      previous = item.id;
    }
    return { items, ...(rows.length > limit ? { nextAfter: items.at(-1)!.id } : {}) };
  }
}
export type { Actor as AgentDelegationActor, Access as AgentDelegationAccess, RecordValue as AgentDelegationRecord, Options as AgentDelegationStoreOptions };
