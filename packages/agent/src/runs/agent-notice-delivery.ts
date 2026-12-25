import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { AgentRunScope } from './durable-runs.js';
import { installSchema, openDatabase } from '@app-mixer/shared';
import { isIdentifier } from '../validation.js';
import { AgentError } from '../errors.js';

type Actor = { tenantId: string; principalId: string };
type Status = 'pending' | 'sending' | 'uncertain' | 'delivered';
export type AgentNoticeDelivery = { id: number; noticeId: number; destinationId: string; idempotencyKey: string; status: Status; attempts: number; revision: number };
export type AgentNoticeMessage = {
  noticeId: number;
  tenantId: string;
  agentId: string;
  runId: string;
  kind: 'approval_requested' | 'delegation_renewal_required';
  subjectId: string;
  subjectRevision: number;
};
export type AgentNoticeDeliveryEvent = {
  id: number;
  deliveryId: number;
  revision: number;
  action: 'queued' | 'sending' | 'delivered' | 'uncertain' | 'recovered' | 'reconciled_delivered' | 'reconciled_not_delivered';
  principalId: string;
  observedAt: number;
};
type Access = 'queue' | 'read' | 'dispatch' | 'recover' | 'reconcile';
type Options = {
  scope: AgentRunScope;
  authorize: (actor: Actor, action: Access, delivery: AgentNoticeDelivery, message: AgentNoticeMessage) => boolean | Promise<boolean>;
  authorizeList?: (actor: Actor, scope: AgentRunScope) => boolean | Promise<boolean>;
  clock?: () => number;
};
const valid = isIdentifier;
const positive = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) > 0;

/** Explicit host-driven outbox. Transport and recipient authorization are host responsibilities. */
export class SqliteAgentNoticeDelivery {
  private readonly db: DatabaseSync;
  private readonly scope: AgentRunScope;
  private readonly authorize: Options['authorize'];
  private readonly authorizeList: Options['authorizeList'];
  private readonly clock: () => number;
  private readonly active = new Set<number>();
  constructor(path: string, options: Options) {
    if (
      !options ||
      !options.scope ||
      !valid(options.scope.tenantId) ||
      !valid(options.scope.agentId) ||
      typeof options.authorize !== 'function' ||
      (options.authorizeList !== undefined && typeof options.authorizeList !== 'function') ||
      (options.clock !== undefined && typeof options.clock !== 'function')
    )
      throw Error('Invalid notice delivery configuration');
    this.scope = { tenantId: options.scope.tenantId, agentId: options.scope.agentId };
    this.authorize = options.authorize;
    this.authorizeList = options.authorizeList;
    this.clock = options.clock ?? Date.now;
    this.db = openDatabase(path);
    try {
      this.db.exec('PRAGMA busy_timeout=5000');
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_notices'").get()) throw Error('Notice inbox unavailable');
      installSchema(this.db, () =>
        this.db.exec(`
   CREATE TABLE IF NOT EXISTS agent_notice_deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,notice_id INTEGER NOT NULL,destination_id TEXT NOT NULL,
     idempotency_key TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','sending','uncertain','delivered')),attempts INTEGER NOT NULL,revision INTEGER NOT NULL,UNIQUE(tenant_id,agent_id,
       notice_id,destination_id));
   CREATE TABLE IF NOT EXISTS agent_notice_delivery_events (id INTEGER PRIMARY KEY AUTOINCREMENT,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,delivery_id INTEGER NOT NULL,revision INTEGER NOT NULL,
     action TEXT NOT NULL,principal_id TEXT NOT NULL,observed_at INTEGER NOT NULL,UNIQUE(tenant_id,agent_id,delivery_id,revision));
   CREATE TRIGGER IF NOT EXISTS notice_delivery_events_no_replace BEFORE INSERT ON agent_notice_delivery_events WHEN (NEW.id>0 AND EXISTS(SELECT 1 FROM agent_notice_delivery_events WHERE id=NEW.id)) 
     OR EXISTS(SELECT 1 FROM agent_notice_delivery_events WHERE tenant_id=NEW.tenant_id AND agent_id=NEW.agent_id AND delivery_id=NEW.delivery_id AND revision=NEW.revision) BEGIN SELECT RAISE(ABORT,
       'Delivery events are immutable'); END;
   CREATE TRIGGER IF NOT EXISTS notice_delivery_events_no_update BEFORE UPDATE ON agent_notice_delivery_events BEGIN SELECT RAISE(ABORT,'Delivery events are immutable'); END;
   CREATE TRIGGER IF NOT EXISTS notice_delivery_events_no_delete BEFORE DELETE ON agent_notice_delivery_events BEGIN SELECT RAISE(ABORT,'Delivery events are immutable'); END;
  `)
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    if (this.active.size) throw Error('Notice delivery active');
    this.db.close();
  }
  private who(actor: Actor): Actor {
    if (!actor || actor.tenantId !== this.scope.tenantId || !valid(actor.principalId)) throw Error('Invalid notice delivery actor');
    return { tenantId: actor.tenantId, principalId: actor.principalId };
  }
  private row(id: number): AgentNoticeDelivery | undefined {
    const r = this.db.prepare('SELECT * FROM agent_notice_deliveries WHERE tenant_id=? AND agent_id=? AND id=?').get(this.scope.tenantId, this.scope.agentId, id);
    return r
      ? {
          id: Number(r.id),
          noticeId: Number(r.notice_id),
          destinationId: String(r.destination_id),
          idempotencyKey: String(r.idempotency_key),
          status: r.status as Status,
          attempts: Number(r.attempts),
          revision: Number(r.revision)
        }
      : undefined;
  }
  private async permit(actor: Actor, action: Access, delivery: AgentNoticeDelivery): Promise<void> {
    const message = this.message(delivery.noticeId);
    if (!message) throw new AgentError('not_found', 'Notice not found');
    if ((await this.authorize({ ...actor }, action, { ...delivery }, { ...message })) !== true) throw Error('Notice delivery access denied');
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private recordEvent(delivery: AgentNoticeDelivery, action: AgentNoticeDeliveryEvent['action'], actor: Actor): void {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0) throw Error('Invalid clock');
    this.db
      .prepare('INSERT INTO agent_notice_delivery_events (tenant_id,agent_id,delivery_id,revision,action,principal_id,observed_at) VALUES (?,?,?,?,?,?,?)')
      .run(this.scope.tenantId, this.scope.agentId, delivery.id, delivery.revision, action, actor.principalId, now);
  }
  private message(noticeId: number): AgentNoticeMessage | undefined {
    const r = this.db.prepare('SELECT * FROM agent_notices WHERE tenant_id=? AND agent_id=? AND id=?').get(this.scope.tenantId, this.scope.agentId, noticeId);
    return r
      ? {
          noticeId,
          tenantId: this.scope.tenantId,
          agentId: this.scope.agentId,
          runId: String(r.run_id),
          kind: r.kind as AgentNoticeMessage['kind'],
          subjectId: String(r.subject_id),
          subjectRevision: Number(r.subject_revision)
        }
      : undefined;
  }
  private actionable(message: AgentNoticeMessage): boolean {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0) throw Error('Invalid clock');
    const run = this.db.prepare('SELECT status,archived,deadline FROM agent_runs WHERE tenant_id=? AND agent_id=? AND run_id=?').get(this.scope.tenantId, this.scope.agentId, message.runId);
    if (!run || run.archived === 1 || ['succeeded', 'failed', 'cancelled'].includes(String(run.status)) || Number(run.deadline) <= now) return false;
    if (message.kind === 'approval_requested') {
      const a = this.db
        .prepare('SELECT status,expires_at FROM agent_approvals WHERE tenant_id=? AND agent_id=? AND run_id=? AND action_id=?')
        .get(this.scope.tenantId, this.scope.agentId, message.runId, message.subjectId);
      return !!a && a.status === 'pending' && Number(a.expires_at) > now;
    }
    if (message.kind === 'delegation_renewal_required') {
      const w = this.db.prepare('SELECT grant_id,grant_revision FROM agent_delegation_waits WHERE tenant_id=? AND agent_id=? AND run_id=?').get(this.scope.tenantId, this.scope.agentId, message.runId),
        g = this.db
          .prepare('SELECT revision,revoked,expires_at FROM agent_delegations WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=?')
          .get(this.scope.tenantId, this.scope.agentId, message.runId, message.subjectId);
      return (
        run.status === 'paused' &&
        !!w &&
        w.grant_id === message.subjectId &&
        Number(w.grant_revision) === message.subjectRevision &&
        !!g &&
        g.revoked !== 1 &&
        Number(g.revision) === message.subjectRevision &&
        Number(g.expires_at) <= now
      );
    }
    return false;
  }
  async queue(actor: Actor, noticeId: number, destinationId: string): Promise<AgentNoticeDelivery> {
    const who = this.who(actor);
    if (!positive(noticeId) || !valid(destinationId)) throw Error('Invalid notice delivery');
    const existing = this.db
        .prepare('SELECT id FROM agent_notice_deliveries WHERE tenant_id=? AND agent_id=? AND notice_id=? AND destination_id=?')
        .get(this.scope.tenantId, this.scope.agentId, noticeId, destinationId),
      candidate = existing ? this.row(Number(existing.id))! : { id: 0, noticeId, destinationId, idempotencyKey: '', status: 'pending' as const, attempts: 0, revision: 0 };
    await this.permit(who, 'queue', candidate);
    return this.transaction(() => {
      const message = this.message(noticeId);
      if (!message) throw new AgentError('not_found', 'Notice not found');
      const current = this.db
        .prepare('SELECT id FROM agent_notice_deliveries WHERE tenant_id=? AND agent_id=? AND notice_id=? AND destination_id=?')
        .get(this.scope.tenantId, this.scope.agentId, noticeId, destinationId);
      if (current) {
        const row = this.row(Number(current.id))!;
        if (row.id !== candidate.id || row.revision !== candidate.revision) throw Error('Notice delivery changed');
        return row;
      }
      if (candidate.id !== 0) throw Error('Notice delivery changed');
      if (!this.actionable(message)) throw Error('Notice is not actionable');
      const inserted = this.db
          .prepare("INSERT INTO agent_notice_deliveries (tenant_id,agent_id,notice_id,destination_id,idempotency_key,status,attempts,revision) VALUES (?,?,?,?,?,'pending',0,1)")
          .run(this.scope.tenantId, this.scope.agentId, noticeId, destinationId, randomUUID()),
        row = this.row(Number(inserted.lastInsertRowid))!;
      this.recordEvent(row, 'queued', who);
      return row;
    });
  }
  async get(actor: Actor, id: number): Promise<AgentNoticeDelivery | undefined> {
    const who = this.who(actor);
    if (!positive(id)) throw Error('Invalid notice delivery');
    const row = this.row(id);
    if (!row) return undefined;
    await this.permit(who, 'read', row);
    const current = this.row(id);
    if (!current || current.revision !== row.revision) throw Error('Notice delivery changed');
    return current;
  }
  async history(actor: Actor, id: number, options: { after?: number; limit?: number } = {}): Promise<{ items: AgentNoticeDeliveryEvent[]; nextAfter?: number }> {
    const who = this.who(actor),
      after = options?.after ?? 0,
      limit = options?.limit ?? 50;
    if (!positive(id) || !options || !Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid notice delivery history');
    const before = this.row(id);
    if (!before) throw Error('Notice delivery not found');
    await this.permit(who, 'read', before);
    const rows = this.db
        .prepare('SELECT id,delivery_id,revision,action,principal_id,observed_at FROM agent_notice_delivery_events WHERE tenant_id=? AND agent_id=? AND delivery_id=? AND id>? ORDER BY id LIMIT ?')
        .all(this.scope.tenantId, this.scope.agentId, id, after, limit),
      current = this.row(id);
    if (!current || current.revision !== before.revision) throw Error('Notice delivery changed');
    const items = rows.map(row => ({
      id: Number(row.id),
      deliveryId: Number(row.delivery_id),
      revision: Number(row.revision),
      action: row.action as AgentNoticeDeliveryEvent['action'],
      principalId: String(row.principal_id),
      observedAt: Number(row.observed_at)
    }));
    return { items, ...(rows.length === limit ? { nextAfter: Number(rows.at(-1)!.id) } : {}) };
  }
  async list(actor: Actor, options: { after?: number; limit?: number } = {}): Promise<{ items: AgentNoticeDelivery[]; nextAfter?: number }> {
    const who = this.who(actor),
      after = options?.after ?? 0,
      limit = options?.limit ?? 50;
    if (!options || !Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid notice delivery listing');
    if (!this.authorizeList || (await this.authorizeList({ ...who }, { ...this.scope })) !== true) throw Error('Notice delivery access denied');
    const rows = this.db.prepare('SELECT id FROM agent_notice_deliveries WHERE tenant_id=? AND agent_id=? AND id>? ORDER BY id LIMIT ?').all(this.scope.tenantId, this.scope.agentId, after, limit),
      items: AgentNoticeDelivery[] = [];
    for (const entry of rows) {
      const before = this.row(Number(entry.id));
      if (!before) continue;
      const message = this.message(before.noticeId);
      if (!message) continue;
      if ((await this.authorize({ ...who }, 'read', { ...before }, { ...message })) !== true) continue;
      const current = this.row(before.id);
      if (current && current.revision === before.revision) items.push(current);
    }
    return { items, ...(rows.length === limit ? { nextAfter: Number(rows.at(-1)!.id) } : {}) };
  }
  async dispatch(actor: Actor, id: number, send: (message: AgentNoticeMessage, destinationId: string, idempotencyKey: string) => Promise<void>): Promise<AgentNoticeDelivery> {
    const who = this.who(actor);
    if (!positive(id) || typeof send !== 'function') throw Error('Invalid notice delivery');
    const before = this.row(id);
    if (!before) throw Error('Notice delivery not found');
    await this.permit(who, 'dispatch', before);
    const message = this.transaction(() => {
      const current = this.row(id),
        notice = current && this.message(current.noticeId);
      if (!current || current.revision !== before.revision || current.status !== 'pending') throw Error('Notice delivery changed');
      if (current.attempts >= 100) throw Error('Notice delivery attempt limit');
      if (!notice || !this.actionable(notice)) throw Error('Notice is not actionable');
      this.db.prepare("UPDATE agent_notice_deliveries SET status='sending',attempts=attempts+1,revision=revision+1 WHERE id=?").run(id);
      this.recordEvent(this.row(id)!, 'sending', who);
      return notice;
    });
    this.active.add(id);
    try {
      await send({ ...message }, before.destinationId, before.idempotencyKey);
      return this.transaction(() => {
        const row = this.row(id);
        if (!row || row.status !== 'sending' || row.revision !== before.revision + 1) throw Error('Notice delivery changed');
        this.db.prepare("UPDATE agent_notice_deliveries SET status='delivered',revision=revision+1 WHERE id=?").run(id);
        const updated = this.row(id)!;
        this.recordEvent(updated, 'delivered', who);
        return updated;
      });
    } catch (error) {
      try {
        this.transaction(() => {
          const row = this.row(id);
          if (row?.status === 'sending' && row.revision === before.revision + 1) {
            this.db.prepare("UPDATE agent_notice_deliveries SET status='uncertain',revision=revision+1 WHERE id=?").run(id);
            this.recordEvent(this.row(id)!, 'uncertain', who);
          }
        });
      } catch {}
      throw Error('Notice delivery outcome uncertain', { cause: error });
    } finally {
      this.active.delete(id);
    }
  }
  async recover(actor: Actor, id: number): Promise<AgentNoticeDelivery> {
    const who = this.who(actor);
    if (!positive(id) || this.active.has(id)) throw Error('Invalid notice recovery');
    const before = this.row(id);
    if (!before || before.status !== 'sending') throw Error('Invalid notice delivery state');
    await this.permit(who, 'recover', before);
    return this.transaction(() => {
      const row = this.row(id);
      if (this.active.has(id) || !row || row.status !== 'sending' || row.revision !== before.revision) throw Error('Notice delivery changed');
      this.db.prepare("UPDATE agent_notice_deliveries SET status='uncertain',revision=revision+1 WHERE id=?").run(id);
      const updated = this.row(id)!;
      this.recordEvent(updated, 'recovered', who);
      return updated;
    });
  }
  async reconcile(actor: Actor, id: number, outcome: 'delivered' | 'not_delivered'): Promise<AgentNoticeDelivery> {
    const who = this.who(actor);
    if (!positive(id) || !['delivered', 'not_delivered'].includes(outcome)) throw Error('Invalid notice reconciliation');
    const before = this.row(id);
    if (!before || before.status !== 'uncertain') throw Error('Invalid notice delivery state');
    await this.permit(who, 'reconcile', before);
    return this.transaction(() => {
      const row = this.row(id);
      if (!row || row.status !== 'uncertain' || row.revision !== before.revision) throw Error('Notice delivery changed');
      this.db.prepare('UPDATE agent_notice_deliveries SET status=?,revision=revision+1 WHERE id=?').run(outcome === 'delivered' ? 'delivered' : 'pending', id);
      const updated = this.row(id)!;
      this.recordEvent(updated, outcome === 'delivered' ? 'reconciled_delivered' : 'reconciled_not_delivered', who);
      return updated;
    });
  }
  /** Verify positive receiver evidence before reconciling; missing evidence never enables retry. */
  async verifyAndReconcileDelivered(
    actor: Actor,
    id: number,
    verify: (message: AgentNoticeMessage, destinationId: string, idempotencyKey: string) => Promise<boolean>
  ): Promise<AgentNoticeDelivery | undefined> {
    const who = this.who(actor);
    if (!positive(id) || typeof verify !== 'function') throw Error('Invalid notice reconciliation');
    const before = this.row(id);
    if (!before || before.status !== 'uncertain') throw Error('Invalid notice delivery state');
    await this.permit(who, 'reconcile', before);
    const message = this.message(before.noticeId);
    if (!message) throw new AgentError('not_found', 'Notice not found');
    if ((await verify({ ...message }, before.destinationId, before.idempotencyKey)) !== true) return undefined;
    await this.permit(who, 'reconcile', before);
    return this.transaction(() => {
      const row = this.row(id);
      if (!row || row.status !== 'uncertain' || row.revision !== before.revision) throw Error('Notice delivery changed');
      this.db.prepare("UPDATE agent_notice_deliveries SET status='delivered',revision=revision+1 WHERE id=?").run(id);
      const updated = this.row(id)!;
      this.recordEvent(updated, 'reconciled_delivered', who);
      return updated;
    });
  }
}
export type { Options as AgentNoticeDeliveryOptions, Actor as AgentNoticeDeliveryActor, Access as AgentNoticeDeliveryAccess };
