import { DatabaseSync } from 'node:sqlite';
import { type AgentRunScope } from './durable-runs.js';
import { installSchema, openDatabase } from '@app-mixer/shared';
import { isIdentifier, isNonNegativeInteger } from '../validation.js';
import { AgentError } from '../errors.js';

type Actor = { tenantId: string; principalId: string };
type Kind = 'approval_requested' | 'delegation_renewal_required';
export type AgentNotice = {
  id: number;
  tenantId: string;
  agentId: string;
  runId: string;
  kind: Kind;
  subjectId: string;
  subjectRevision: number;
  createdAt: number;
  actionable: boolean;
  acknowledgedAt: number | null;
};
type Access = 'list' | 'read' | 'acknowledge';
type Options = {
  scope: AgentRunScope;
  authorize: (actor: Actor, action: Access, notice: AgentNotice | null, signal: AbortSignal) => boolean | Promise<boolean>;
  clock?: () => number;
  timeoutMs?: number;
  maxPending?: number;
};
const valid = isIdentifier;
const integer = isNonNegativeInteger;
export function ensureAgentNoticeSchema(db: DatabaseSync): void {
  db.exec(`
 CREATE TABLE IF NOT EXISTS agent_notices (id INTEGER PRIMARY KEY AUTOINCREMENT,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,subject_id TEXT NOT NULL,
   subject_revision INTEGER NOT NULL,created_at INTEGER NOT NULL,UNIQUE(tenant_id,agent_id,run_id,kind,subject_id,subject_revision));
 CREATE TABLE IF NOT EXISTS agent_notice_receipts (notice_id INTEGER NOT NULL,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,principal_id TEXT NOT NULL,acknowledged_at INTEGER NOT NULL,PRIMARY 
   KEY(notice_id,tenant_id,agent_id,principal_id));
 CREATE TRIGGER IF NOT EXISTS agent_notices_no_replace BEFORE INSERT ON agent_notices WHEN NEW.id>0 AND EXISTS(SELECT 1 FROM agent_notices WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'Notices are 
   immutable'); END;
 CREATE TRIGGER IF NOT EXISTS agent_notices_no_update BEFORE UPDATE ON agent_notices BEGIN SELECT RAISE(ABORT,'Notices are immutable'); END;
 CREATE TRIGGER IF NOT EXISTS agent_notices_no_delete BEFORE DELETE ON agent_notices BEGIN SELECT RAISE(ABORT,'Notices are immutable'); END;
 CREATE TRIGGER IF NOT EXISTS agent_receipts_no_replace BEFORE INSERT ON agent_notice_receipts WHEN EXISTS(SELECT 1 FROM agent_notice_receipts WHERE notice_id=NEW.notice_id AND 
   tenant_id=NEW.tenant_id 
   AND agent_id=NEW.agent_id AND principal_id=NEW.principal_id) BEGIN SELECT RAISE(ABORT,'Receipts are immutable'); END;
 CREATE TRIGGER IF NOT EXISTS agent_receipts_no_update BEFORE UPDATE ON agent_notice_receipts BEGIN SELECT RAISE(ABORT,'Receipts are immutable'); END;
 CREATE TRIGGER IF NOT EXISTS agent_receipts_no_delete BEFORE DELETE ON agent_notice_receipts BEGIN SELECT RAISE(ABORT,'Receipts are immutable'); END;`);
}
export function insertAgentNotice(db: DatabaseSync, scope: AgentRunScope, runId: string, kind: Kind, subjectId: string, revision: number, now: number): void {
  db.prepare('INSERT INTO agent_notices (tenant_id,agent_id,run_id,kind,subject_id,subject_revision,created_at) VALUES (?,?,?,?,?,?,?)').run(
    scope.tenantId,
    scope.agentId,
    runId,
    kind,
    subjectId,
    revision,
    now
  );
}
/** Authorized local inbox; acknowledgements are per principal and do not decide a request. */
export class SqliteAgentNotices {
  private readonly db: DatabaseSync;
  private readonly scope: AgentRunScope;
  private readonly authorize: Options['authorize'];
  private readonly clock: () => number;
  private readonly timeoutMs: number | undefined;
  private readonly maxPending: number | undefined;
  private inFlight = 0;
  constructor(path: string, options: Options) {
    if (
      !options ||
      !options.scope ||
      !valid(options.scope.tenantId) ||
      !valid(options.scope.agentId) ||
      typeof options.authorize !== 'function' ||
      (options.clock !== undefined && typeof options.clock !== 'function')
    )
      throw Error('Invalid notice configuration');
    if (
      (options.timeoutMs === undefined) !== (options.maxPending === undefined) ||
      (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 30000)) ||
      (options.maxPending !== undefined && (!Number.isInteger(options.maxPending) || options.maxPending < 1 || options.maxPending > 100))
    )
      throw Error('Invalid notice configuration');
    this.timeoutMs = options.timeoutMs;
    this.maxPending = options.maxPending;
    this.scope = { ...options.scope };
    this.authorize = options.authorize;
    this.clock = options.clock ?? Date.now;
    this.db = openDatabase(path);
    try {
      this.db.exec('PRAGMA busy_timeout=5000');
      installSchema(this.db, () => ensureAgentNoticeSchema(this.db));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    this.db.close();
  }
  isBoundTo(scope: AgentRunScope): boolean {
    return !!scope && scope.tenantId === this.scope.tenantId && scope.agentId === this.scope.agentId;
  }
  private actor(actor: Actor): Actor {
    if (!actor || actor.tenantId !== this.scope.tenantId || !valid(actor.principalId)) throw Error('Invalid notice actor');
    return { tenantId: actor.tenantId, principalId: actor.principalId };
  }
  private now(): number {
    const now = this.clock();
    if (!integer(now)) throw Error('Invalid clock');
    return now;
  }
  private async allowed(actor: Actor, action: Access, notice: AgentNotice | null, parentSignal?: AbortSignal): Promise<boolean> {
    const controller = new AbortController(),
      signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal,
      identity = { ...actor },
      snapshot = notice ? { ...notice } : null;
    if (signal.aborted) throw new AgentError('unavailable', 'Notice authorization unavailable');
    if (this.timeoutMs === undefined && !parentSignal) return (await this.authorize(identity, action, snapshot, signal)) === true;
    if (this.timeoutMs !== undefined) {
      if (this.inFlight >= this.maxPending!) throw new AgentError('unavailable', 'Notice authorization unavailable');
      this.inFlight++;
    }
    const task = Promise.resolve().then(() => {
      if (signal.aborted) throw new AgentError('unavailable', 'Notice authorization unavailable');
      return this.authorize(identity, action, snapshot, signal);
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
      abort = () => reject(new AgentError('unavailable', 'Notice authorization unavailable'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    if (this.timeoutMs !== undefined) timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const result = await Promise.race([task, cancelled]);
      if (signal.aborted) throw new AgentError('unavailable', 'Notice authorization unavailable');
      return result === true;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  private async permit(actor: Actor, action: Access, notice: AgentNotice | null, signal?: AbortSignal): Promise<void> {
    if (!(await this.allowed(actor, action, notice, signal))) throw new AgentError('denied', 'Notice access denied');
  }
  private row(id: number, actor: Actor): AgentNotice | undefined {
    const row = this.db
      .prepare(
        'SELECT n.*,r.acknowledged_at FROM agent_notices n LEFT JOIN agent_notice_receipts r ON r.notice_id=n.id AND r.tenant_id=n.tenant_id AND r.agent_id=n.agent_id AND r.principal_id=? WHERE ' +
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
          '' +
          'n.tenant_id=? AND n.agent_id=? AND n.id=?'
      )
      .get(actor.principalId, this.scope.tenantId, this.scope.agentId, id);
    if (!row) return undefined;
    const runId = String(row.run_id),
      kind = String(row.kind) as Kind,
      subjectId = String(row.subject_id),
      subjectRevision = Number(row.subject_revision),
      now = this.now();
    let actionable = false;
    const run = this.db.prepare('SELECT status,archived,deadline FROM agent_runs WHERE tenant_id=? AND agent_id=? AND run_id=?').get(this.scope.tenantId, this.scope.agentId, runId);
    if (run && run.archived !== 1 && !['succeeded', 'failed', 'cancelled'].includes(String(run.status)) && Number(run.deadline) > now) {
      if (kind === 'approval_requested') {
        const a = this.db
          .prepare('SELECT status,expires_at FROM agent_approvals WHERE tenant_id=? AND agent_id=? AND run_id=? AND action_id=?')
          .get(this.scope.tenantId, this.scope.agentId, runId, subjectId);
        actionable = !!a && a.status === 'pending' && Number(a.expires_at) > now;
      } else if (kind === 'delegation_renewal_required') {
        const w = this.db.prepare('SELECT grant_id,grant_revision FROM agent_delegation_waits WHERE tenant_id=? AND agent_id=? AND run_id=?').get(this.scope.tenantId, this.scope.agentId, runId);
        const g = this.db
          .prepare('SELECT revision,revoked,expires_at FROM agent_delegations WHERE tenant_id=? AND agent_id=? AND run_id=? AND grant_id=?')
          .get(this.scope.tenantId, this.scope.agentId, runId, subjectId);
        actionable =
          run.status === 'paused' &&
          !!w &&
          w.grant_id === subjectId &&
          Number(w.grant_revision) === subjectRevision &&
          !!g &&
          g.revoked !== 1 &&
          Number(g.revision) === subjectRevision &&
          Number(g.expires_at) <= now;
      }
    }
    return {
      id: Number(row.id),
      ...this.scope,
      runId,
      kind,
      subjectId,
      subjectRevision,
      createdAt: Number(row.created_at),
      actionable,
      acknowledgedAt: row.acknowledged_at === null ? null : Number(row.acknowledged_at)
    };
  }
  async list(actor: Actor, options: { after?: number; limit?: number } = {}, callerSignal?: AbortSignal): Promise<{ items: AgentNotice[]; nextAfter?: number }> {
    const who = this.actor(actor),
      after = options?.after ?? 0,
      limit = options?.limit ?? 50;
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) throw Error('Invalid notice signal');
    if (!options || !integer(after) || !integer(limit) || limit < 1 || limit > 100) throw Error('Invalid notice listing');
    const controller = new AbortController(),
      signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal,
      timer = this.timeoutMs === undefined ? undefined : setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      await this.permit(who, 'list', null, signal);
      const rows = this.db.prepare('SELECT id FROM agent_notices WHERE tenant_id=? AND agent_id=? AND id>? ORDER BY id LIMIT ?').all(this.scope.tenantId, this.scope.agentId, after, limit),
        selected: AgentNotice[] = [];
      for (const row of rows) {
        const notice = this.row(Number(row.id), who);
        if (!notice) continue;
        if ((await this.allowed(who, 'read', notice, signal)) !== true) continue;
        const current = this.row(notice.id, who);
        if (current && JSON.stringify(current) === JSON.stringify(notice)) selected.push(current);
      }
      const confirmed: AgentNotice[] = [];
      for (const notice of selected) if ((await this.allowed(who, 'read', notice, signal)) === true) confirmed.push(notice);
      await this.permit(who, 'list', null, signal);
      if (signal.aborted) throw new AgentError('unavailable', 'Notice authorization unavailable');
      const items = confirmed.filter(notice => {
        const current = this.row(notice.id, who);
        return !!current && JSON.stringify(current) === JSON.stringify(notice);
      });
      return { items, ...(rows.length === limit ? { nextAfter: Number(rows.at(-1)!.id) } : {}) };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  async acknowledge(actor: Actor, id: number, callerSignal?: AbortSignal): Promise<AgentNotice> {
    const who = this.actor(actor);
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) throw Error('Invalid notice signal');
    if (!integer(id) || id < 1) throw Error('Invalid notice');
    const controller = new AbortController(),
      signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal,
      timer = this.timeoutMs === undefined ? undefined : setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const before = this.row(id, who);
      await this.permit(who, 'read', before ?? null, signal);
      await this.permit(who, 'acknowledge', before ?? null, signal);
      if (signal.aborted) throw new AgentError('unavailable', 'Notice authorization unavailable');
      if (!before) throw new AgentError('not_found', 'Notice not found');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const current = this.row(id, who);
        if (!current) throw new AgentError('not_found', 'Notice not found');
        if (JSON.stringify(current) !== JSON.stringify(before)) throw new AgentError('conflict', 'Notice changed');
        if (current.acknowledgedAt === null) this.db.prepare('INSERT INTO agent_notice_receipts VALUES (?,?,?,?,?)').run(id, this.scope.tenantId, this.scope.agentId, who.principalId, this.now());
        const result = this.row(id, who)!;
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
export type { Actor as AgentNoticeActor, Access as AgentNoticeAccess, Options as AgentNoticeOptions };
