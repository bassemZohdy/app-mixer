import { DatabaseSync } from 'node:sqlite';
import { ensureAgentRunTerminalSchema } from './agent-run-terminal.js';
import type { AgentRunScope } from './durable-runs.js';
import { installSchema, openDatabase } from '@app-mixer/shared';
import { isIdentifier } from '../validation.js';

type Actor = { tenantId: string; principalId: string };
export type AgentWakeupRetentionTarget = { runId: string; sourceId: string; eventId: string };
type Options = {
  scope: AgentRunScope;
  authorizeScope: (actor: Actor, scope: AgentRunScope, signal?: AbortSignal) => boolean | Promise<boolean>;
  authorize: (actor: Actor, action: 'redact' | 'read', target: AgentWakeupRetentionTarget, signal?: AbortSignal) => boolean | Promise<boolean>;
  authorizeDiscovery?: (actor: Actor, scope: AgentRunScope, signal?: AbortSignal) => boolean | Promise<boolean>;
  authorizationTimeoutMs?: number;
  maxPendingAuthorizations?: number;
};
export type AgentWakeupRedactionCandidate = AgentWakeupRetentionTarget & { id: number; status: 'succeeded' | 'failed' | 'cancelled'; observedAt?: number; completedAt?: number };
const id = isIdentifier;
/** Explicit host-authorized payload redaction for wakeups of terminal runs. */
export class SqliteAgentWakeupRetention {
  private readonly db: DatabaseSync;
  private readonly scope: AgentRunScope;
  private readonly authorizeScope: Options['authorizeScope'];
  private readonly authorize: Options['authorize'];
  private readonly authorizeDiscovery: Options['authorizeDiscovery'];
  private readonly authorizationTimeoutMs?: number | undefined;
  private readonly maxPendingAuthorizations?: number | undefined;
  private authorizationsInFlight = 0;
  constructor(path: string, options: Options) {
    if (
      typeof path !== 'string' ||
      !path ||
      !options ||
      !options.scope ||
      !id(options.scope.tenantId) ||
      !id(options.scope.agentId) ||
      typeof options.authorizeScope !== 'function' ||
      typeof options.authorize !== 'function' ||
      (options.authorizeDiscovery !== undefined && typeof options.authorizeDiscovery !== 'function') ||
      (options.authorizationTimeoutMs === undefined) !== (options.maxPendingAuthorizations === undefined) ||
      (options.authorizationTimeoutMs !== undefined && (!Number.isInteger(options.authorizationTimeoutMs) || options.authorizationTimeoutMs < 100 || options.authorizationTimeoutMs > 30000)) ||
      (options.maxPendingAuthorizations !== undefined && (!Number.isInteger(options.maxPendingAuthorizations) || options.maxPendingAuthorizations < 1 || options.maxPendingAuthorizations > 100))
    )
      throw Error('Invalid wakeup retention');
    this.scope = { tenantId: options.scope.tenantId, agentId: options.scope.agentId };
    this.authorizeScope = options.authorizeScope;
    this.authorize = options.authorize;
    this.authorizeDiscovery = options.authorizeDiscovery;
    this.authorizationTimeoutMs = options.authorizationTimeoutMs;
    this.maxPendingAuthorizations = options.maxPendingAuthorizations;
    this.db = openDatabase(path);
    try {
      this.db.exec('PRAGMA busy_timeout=5000');
      for (const table of ['agent_runs', 'agent_run_wakeups', 'agent_run_wakeup_redactions'])
        if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) throw Error('Wakeup retention unavailable');
      installSchema(this.db, () => ensureAgentRunTerminalSchema(this.db));
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    this.db.close();
  }
  private actor(actor: Actor, sourceId: string, eventId: string, signal?: AbortSignal): Actor {
    if (!actor || actor.tenantId !== this.scope.tenantId || !id(actor.principalId) || !id(sourceId) || !id(eventId) || (signal !== undefined && !(signal instanceof AbortSignal)))
      throw Error('Invalid wakeup retention request');
    return { tenantId: actor.tenantId, principalId: actor.principalId };
  }
  private check(signal?: AbortSignal): void {
    if (signal?.aborted) throw Error('Wakeup retention cancelled');
  }
  private async decision(callback: (signal?: AbortSignal) => boolean | Promise<boolean>, parent?: AbortSignal): Promise<boolean> {
    this.check(parent);
    if (this.authorizationTimeoutMs === undefined) {
      let result: boolean;
      try {
        result = await callback(parent);
      } catch (error) {
        this.check(parent);
        throw error;
      }
      this.check(parent);
      return result === true;
    }
    if (this.authorizationsInFlight >= this.maxPendingAuthorizations!) throw Error('Wakeup retention authorization unavailable');
    const controller = new AbortController(),
      signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    this.authorizationsInFlight++;
    const task = Promise.resolve().then(() => {
      this.check(signal);
      return callback(signal);
    });
    void task.then(
      () => {
        this.authorizationsInFlight--;
      },
      () => {
        this.authorizationsInFlight--;
      }
    );
    let abort = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(Error('Wakeup retention authorization unavailable'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    const timer = setTimeout(() => controller.abort(), this.authorizationTimeoutMs);
    try {
      const result = await Promise.race([task, cancelled]);
      this.check(signal);
      return result === true;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  private async scopePermit(actor: Actor, signal?: AbortSignal): Promise<void> {
    if (!(await this.decision(s => this.authorizeScope({ ...actor }, { ...this.scope }, s), signal))) throw Error('Wakeup retention access denied');
  }
  private async targetPermit(actor: Actor, action: 'redact' | 'read', target: AgentWakeupRetentionTarget, signal?: AbortSignal): Promise<void> {
    if (!(await this.decision(s => this.authorize({ ...actor }, action, { ...target }, s), signal))) throw Error('Wakeup retention access denied');
  }
  private target(sourceId: string, eventId: string): AgentWakeupRetentionTarget | undefined {
    const row = this.db.prepare('SELECT run_id FROM agent_run_wakeups WHERE tenant_id=? AND agent_id=? AND source_id=? AND event_id=?').get(this.scope.tenantId, this.scope.agentId, sourceId, eventId);
    if (!row) return undefined;
    if (!id(row.run_id)) throw Error('Invalid wakeup retention data');
    return { runId: row.run_id, sourceId, eventId };
  }
  /** Discover terminal unredacted wakeups without reading their payloads. */
  async listCandidates(
    actor: Actor,
    options: { after?: number; limit?: number; observedBefore?: number; completedBefore?: number; includeObservedAt?: boolean; includeCompletedAt?: boolean } = {},
    signal?: AbortSignal
  ): Promise<{ items: AgentWakeupRedactionCandidate[]; nextAfter?: number }> {
    const who = this.actor(actor, 'discovery', 'discovery', signal),
      after = options?.after ?? 0,
      limit = options?.limit ?? 50,
      observedBefore = options?.observedBefore,
      completedBefore = options?.completedBefore,
      includeObservedAt = options?.includeObservedAt ?? false,
      includeCompletedAt = options?.includeCompletedAt ?? false;
    if (
      !options ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      Object.keys(options).some(k => !['after', 'limit', 'observedBefore', 'completedBefore', 'includeObservedAt', 'includeCompletedAt'].includes(k)) ||
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (observedBefore !== undefined && (!Number.isSafeInteger(observedBefore) || observedBefore < 0)) ||
      (completedBefore !== undefined && (!Number.isSafeInteger(completedBefore) || completedBefore < 0)) ||
      typeof includeObservedAt !== 'boolean' ||
      typeof includeCompletedAt !== 'boolean' ||
      !this.authorizeDiscovery
    )
      throw Error('Invalid wakeup retention discovery');
    const permit = async () => {
      if (!(await this.decision(s => this.authorizeDiscovery!({ ...who }, { ...this.scope }, s), signal))) throw Error('Wakeup retention discovery access denied');
    };
    await this.scopePermit(who, signal);
    await permit();
    const rows = this.db
      .prepare(
        'SELECT w.id,w.run_id,w.source_id,w.event_id,w.observed_at,r.status,' +
          't.completed_at FROM agent_run_wakeups w JOIN agent_runs r ON r.tenant_id=w.tenant_id AND r.agent_id=w.agent_id AND r.run_id=w.run_id LEFT JOIN agent_run_wakeup_redactions d ON ' +
          'd.wakeup_id=w.id AND d.tenant_id=w.tenant_id AND d.agent_id=w.agent_id LEFT JOIN agent_run_terminal_times t ON t.tenant_id=w.tenant_id AND t.agent_id=w.agent_id AND t.run_id=w.run_id ' +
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
          "WHERE w.tenant_id=? AND w.agent_id=? AND w.id>? AND r.status IN ('succeeded','failed'," +
          "'cancelled') AND d.wakeup_id IS NULL AND (? IS NULL OR w.observed_at<?) AND (? IS NULL OR t.completed_at<?) ORDER BY w.id LIMIT ?"
      )
      .all(this.scope.tenantId, this.scope.agentId, after, observedBefore ?? null, observedBefore ?? null, completedBefore ?? null, completedBefore ?? null, limit + 1);
    const items = rows.slice(0, limit).map(row => {
      if (
        !Number.isSafeInteger(row.id) ||
        Number(row.id) < 1 ||
        !id(row.run_id) ||
        !id(row.source_id) ||
        !id(row.event_id) ||
        !['succeeded', 'failed', 'cancelled'].includes(String(row.status)) ||
        !Number.isSafeInteger(row.observed_at) ||
        Number(row.observed_at) < 0 ||
        (row.completed_at !== null && (!Number.isSafeInteger(row.completed_at) || Number(row.completed_at) < 0))
      )
        throw Error('Invalid wakeup retention data');
      return {
        id: Number(row.id),
        runId: row.run_id,
        sourceId: row.source_id,
        eventId: row.event_id,
        status: row.status as AgentWakeupRedactionCandidate['status'],
        ...(includeObservedAt || observedBefore !== undefined ? { observedAt: Number(row.observed_at) } : {}),
        ...((includeCompletedAt || completedBefore !== undefined) && row.completed_at !== null ? { completedAt: Number(row.completed_at) } : {})
      };
    });
    await permit();
    await this.scopePermit(who, signal);
    return { items, ...(rows.length > limit ? { nextAfter: items[items.length - 1]!.id } : {}) };
  }
  async redact(
    actor: Actor,
    sourceId: string,
    eventId: string,
    now = Date.now(),
    signal?: AbortSignal,
    eligibility?: { minAgeMs: number; clock: () => number; basis?: 'observed' | 'completion' }
  ): Promise<boolean> {
    const who = this.actor(actor, sourceId, eventId, signal);
    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      (eligibility !== undefined &&
        (!eligibility ||
          !Number.isSafeInteger(eligibility.minAgeMs) ||
          eligibility.minAgeMs < 1 ||
          typeof eligibility.clock !== 'function' ||
          (eligibility.basis !== undefined && !['observed', 'completion'].includes(eligibility.basis))))
    )
      throw Error('Invalid wakeup retention request');
    const age = eligibility?.minAgeMs,
      clock = eligibility?.clock,
      basis = eligibility?.basis ?? 'observed';
    await this.scopePermit(who, signal);
    const target = this.target(sourceId, eventId);
    if (!target) throw Error('Wakeup not found');
    await this.targetPermit(who, 'redact', target, signal);
    await this.scopePermit(who, signal);
    await this.targetPermit(who, 'redact', target, signal);
    this.check(signal);
    if (clock) {
      now = clock();
      if (!Number.isSafeInteger(now) || now < 0) throw Error('Invalid clock');
    }
    this.check(signal);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(
          'SELECT w.id,w.run_id,w.observed_at,t.completed_at,r.status,d.wakeup_id AS redacted FROM agent_run_wakeups w JOIN agent_runs r ON r.tenant_id=w.tenant_id AND r.agent_id=w.agent_id AND ' +
            'r.run_id=w.run_id LEFT JOIN agent_run_wakeup_redactions d ON d.wakeup_id=w.id AND d.tenant_id=w.tenant_id AND d.agent_id=w.agent_id LEFT JOIN agent_run_terminal_times t ON ' +
            't.tenant_id=w.tenant_id AND t.agent_id=w.agent_id AND t.run_id=w.run_id WHERE w.tenant_id=? AND w.agent_id=? AND w.source_id=? AND ' +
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
            'w.event_id=?'
        )
        .get(this.scope.tenantId, this.scope.agentId, sourceId, eventId);
      if (!row || row.run_id !== target.runId || !Number.isSafeInteger(row.id) || Number(row.id) < 1) throw Error('Wakeup changed during redaction');
      if (row.redacted !== null) {
        this.db.exec('COMMIT');
        return false;
      }
      if (!['succeeded', 'failed', 'cancelled'].includes(String(row.status))) throw Error('Wakeup run is not terminal');
      const timestamp = basis === 'completion' ? row.completed_at : row.observed_at;
      if (age !== undefined && (timestamp === null || !Number.isSafeInteger(timestamp) || Number(timestamp) < 0 || Number(timestamp) >= now - age)) {
        this.db.exec('COMMIT');
        return false;
      }
      this.db.prepare('INSERT INTO agent_run_wakeup_redactions VALUES (?,?,?,?,?)').run(row.id!, this.scope.tenantId, this.scope.agentId, who.principalId, now);
      const result = this.db.prepare("UPDATE agent_run_wakeups SET payload='null' WHERE id=? AND tenant_id=? AND agent_id=?").run(row.id!, this.scope.tenantId, this.scope.agentId);
      if (result.changes !== 1) throw Error('Wakeup changed during redaction');
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  async getRedaction(actor: Actor, sourceId: string, eventId: string, signal?: AbortSignal): Promise<{ actorId: string; redactedAt: number } | undefined> {
    const who = this.actor(actor, sourceId, eventId, signal);
    await this.scopePermit(who, signal);
    const target = this.target(sourceId, eventId);
    if (!target) throw Error('Wakeup not found');
    await this.targetPermit(who, 'read', target, signal);
    const row = this.db
      .prepare(
        'SELECT d.actor_id,d.redacted_at FROM agent_run_wakeups w JOIN agent_run_wakeup_redactions d ON d.wakeup_id=w.id AND d.tenant_id=w.tenant_id AND d.agent_id=w.agent_id WHERE w.tenant_id=? ' +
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
          'AND w.agent_id=? AND w.source_id=? AND w.event_id=?'
      )
      .get(this.scope.tenantId, this.scope.agentId, sourceId, eventId);
    await this.scopePermit(who, signal);
    await this.targetPermit(who, 'read', target, signal);
    if (!row) return undefined;
    if (!id(row.actor_id) || !Number.isSafeInteger(row.redacted_at) || Number(row.redacted_at) < 0) throw Error('Invalid wakeup retention data');
    return { actorId: row.actor_id, redactedAt: Number(row.redacted_at) };
  }
}
export type { Actor as AgentWakeupRetentionActor, Options as AgentWakeupRetentionOptions };
