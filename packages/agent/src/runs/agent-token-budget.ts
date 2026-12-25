import { DatabaseSync } from 'node:sqlite';
import { type AgentRunScope } from './durable-runs.js';
import { installSchema, openDatabase } from '@app-mixer/shared';
import { isIdentifier, isNonNegativeInteger } from '../validation.js';

type Options = { scope: AgentRunScope; runId: string; leaseToken: string; maxTokens: number; cost?: { currency: string; maxMicros: number }; clock?: () => number };
export type AgentSharedCostBinding = { tenantId: string; budgetId: string; currency: string; maxMicros: number };
export type AgentTokenUsage = { callId: string; reserved: number; used: number | null; status: 'reserved' | 'settled' };
export type AgentCostUsage = { callId: string; currency: string; reserved: number; used: number | null; status: 'reserved' | 'settled' };
export type AgentBudgetReconciliationEvidence = { principalId: string; reference: string };
export type AgentBudgetReconciliationEvent = {
  id: number;
  callId: string;
  principalId: string;
  reference: string;
  usedTokens: number;
  usedCostMicros: number | null;
  currency: string | null;
  recordedAt: number;
};
const valid = isIdentifier;
const integer = isNonNegativeInteger;
/** Lease-fenced local token reservations; hosts must authenticate and authorize operations. */
export class SqliteAgentTokenBudget {
  private readonly db: DatabaseSync;
  private readonly scope: AgentRunScope;
  private readonly runId: string;
  private readonly leaseToken: string;
  private readonly maxTokens: number;
  private readonly clock: () => number;
  private readonly cost: { currency: string; maxMicros: number } | undefined;
  constructor(path: string, options: Options) {
    if (
      !options ||
      !options.scope ||
      !valid(options.scope.tenantId) ||
      !valid(options.scope.agentId) ||
      !valid(options.runId) ||
      !valid(options.leaseToken) ||
      !integer(options.maxTokens) ||
      options.maxTokens < 1 ||
      options.maxTokens > 10000000 ||
      (options.clock !== undefined && typeof options.clock !== 'function') ||
      (options.cost !== undefined &&
        (!options.cost ||
          typeof options.cost.currency !== 'string' ||
          !/^[A-Z]{3}$/.test(options.cost.currency) ||
          !integer(options.cost.maxMicros) ||
          options.cost.maxMicros < 1 ||
          options.cost.maxMicros > 100000000000))
    )
      throw Error('Invalid token budget');
    this.scope = { tenantId: options.scope.tenantId, agentId: options.scope.agentId };
    this.runId = options.runId;
    this.leaseToken = options.leaseToken;
    this.maxTokens = options.maxTokens;
    this.cost = options.cost ? { currency: options.cost.currency, maxMicros: options.cost.maxMicros } : undefined;
    this.clock = options.clock ?? Date.now;
    this.db = openDatabase(path);
    try {
      installSchema(this.db, () =>
        this.db.exec(`PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS agent_token_budgets (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,max_tokens INTEGER NOT NULL,PRIMARY KEY(tenant_id,agent_id,run_id));
  CREATE TABLE IF NOT EXISTS agent_token_calls (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,call_id TEXT NOT NULL,reserved INTEGER NOT NULL,used INTEGER,status TEXT NOT NULL,
    PRIMARY KEY(tenant_id,agent_id,run_id,call_id));
  CREATE TABLE IF NOT EXISTS agent_cost_budgets (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,currency TEXT NOT NULL,max_micros INTEGER NOT NULL,PRIMARY KEY(tenant_id,agent_id,
    run_id));
  CREATE TABLE IF NOT EXISTS agent_shared_cost_binding (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,budget_id TEXT NOT NULL,currency TEXT NOT NULL,max_micros INTEGER NOT NULL,
    PRIMARY KEY(tenant_id,agent_id,run_id));
  CREATE TABLE IF NOT EXISTS agent_cost_calls (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,call_id TEXT NOT NULL,reserved INTEGER NOT NULL,used INTEGER,status TEXT NOT NULL,
    PRIMARY KEY(tenant_id,agent_id,run_id,call_id));
  CREATE TABLE IF NOT EXISTS agent_budget_reconciliations (id INTEGER PRIMARY KEY AUTOINCREMENT,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,call_id TEXT NOT NULL,principal_id 
    TEXT NOT NULL,reference TEXT NOT NULL,used_tokens INTEGER NOT NULL,used_cost_micros INTEGER,currency TEXT,recorded_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS agent_budget_reconciliations_scope ON agent_budget_reconciliations (tenant_id,agent_id,run_id,id);
  CREATE TRIGGER IF NOT EXISTS agent_budget_reconciliations_no_replace BEFORE INSERT ON agent_budget_reconciliations WHEN NEW.id>0 AND EXISTS(SELECT 1 FROM agent_budget_reconciliations WHERE 
    id=NEW.id) BEGIN SELECT RAISE(ABORT,'Budget reconciliation records are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS agent_budget_reconciliations_no_update BEFORE UPDATE ON agent_budget_reconciliations BEGIN SELECT RAISE(ABORT,'Budget reconciliation records are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS agent_budget_reconciliations_no_delete BEFORE DELETE ON agent_budget_reconciliations BEGIN SELECT RAISE(ABORT,'Budget reconciliation records are immutable'); END;`)
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close(): void {
    this.db.close();
  }
  isBoundTo(scope: AgentRunScope, runId: string, maxTokens: number): boolean {
    return !!scope && this.scope.tenantId === scope.tenantId && this.scope.agentId === scope.agentId && this.runId === runId && this.maxTokens === maxTokens;
  }
  hasCostLimit(): boolean {
    return this.cost !== undefined;
  }
  sharedCostBinding(): AgentSharedCostBinding | undefined {
    const row = this.db.prepare('SELECT budget_id,currency,max_micros FROM agent_shared_cost_binding WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (!row) return undefined;
    if (
      !valid(row.budget_id) ||
      typeof row.currency !== 'string' ||
      !this.cost ||
      row.currency !== this.cost.currency ||
      !integer(row.max_micros) ||
      row.max_micros < 1 ||
      row.max_micros > 100000000000
    )
      throw Error('Invalid shared cost binding');
    return { tenantId: this.scope.tenantId, budgetId: row.budget_id, currency: row.currency, maxMicros: row.max_micros };
  }
  private args(): [string, string, string] {
    return [this.scope.tenantId, this.scope.agentId, this.runId];
  }
  private fence(): void {
    const now = this.clock();
    if (!integer(now)) throw Error('Invalid clock');
    const run = this.db.prepare('SELECT status,lease_token,lease_until FROM agent_runs WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (!run || run.status !== 'running' || run.lease_token !== this.leaseToken || typeof run.lease_until !== 'number' || now >= run.lease_until) throw Error('Token budget lease unavailable');
  }
  private transaction<T>(fn: () => T, lease = true): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (lease) this.fence();
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  /** Recheck the run state before starting cross-store recovery. */
  assertUncertain(): void {
    const run = this.db.prepare('SELECT status FROM agent_runs WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (run?.status !== 'uncertain') throw Error('Run is not uncertain');
  }
  /** Recheck the local run lease immediately before a host-controlled dispatch. */
  assertLease(): void {
    this.transaction(() => {});
  }
  private config(): void {
    this.db.prepare('INSERT OR IGNORE INTO agent_token_budgets VALUES (?,?,?,?)').run(...this.args(), this.maxTokens);
    const row = this.db.prepare('SELECT max_tokens FROM agent_token_budgets WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (Number(row?.max_tokens) !== this.maxTokens) throw Error('Token budget conflict');
    let cost = this.db.prepare('SELECT currency,max_micros FROM agent_cost_budgets WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (this.cost && !cost) {
      const previous = this.db.prepare('SELECT 1 FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=? LIMIT 1').get(...this.args());
      if (previous) throw Error('Cannot add cost budget after token calls');
      this.db.prepare('INSERT INTO agent_cost_budgets VALUES (?,?,?,?,?)').run(...this.args(), this.cost.currency, this.cost.maxMicros);
      cost = { currency: this.cost.currency, max_micros: this.cost.maxMicros };
    }
    if (!!cost !== !!this.cost || (cost && this.cost && (cost.currency !== this.cost.currency || Number(cost.max_micros) !== this.cost.maxMicros))) throw Error('Cost budget conflict');
  }
  private sharedBinding(binding?: AgentSharedCostBinding): void {
    if (
      binding !== undefined &&
      (!binding ||
        binding.tenantId !== this.scope.tenantId ||
        !valid(binding.budgetId) ||
        !this.cost ||
        binding.currency !== this.cost.currency ||
        !integer(binding.maxMicros) ||
        binding.maxMicros < 1 ||
        binding.maxMicros > 100000000000)
    )
      throw Error('Invalid shared cost binding');
    const row = this.db.prepare('SELECT budget_id,currency,max_micros FROM agent_shared_cost_binding WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (row) {
      if (!binding || row.budget_id !== binding.budgetId || row.currency !== binding.currency || Number(row.max_micros) !== binding.maxMicros) throw Error('Shared cost binding conflict');
      return;
    }
    if (binding) {
      if (this.db.prepare('SELECT 1 FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=? LIMIT 1').get(...this.args())) throw Error('Cannot add shared cost budget after token calls');
      this.db.prepare('INSERT INTO agent_shared_cost_binding VALUES (?,?,?,?,?,?)').run(...this.args(), binding.budgetId, binding.currency, binding.maxMicros);
    }
  }
  private row(callId: string): AgentTokenUsage | undefined {
    const row = this.db.prepare('SELECT * FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id=?').get(...this.args(), callId);
    return row ? { callId, reserved: Number(row.reserved), used: row.used === null ? null : Number(row.used), status: row.status as AgentTokenUsage['status'] } : undefined;
  }
  get(callId: string): AgentTokenUsage | undefined {
    if (!valid(callId)) throw Error('Invalid token call');
    return this.row(callId);
  }
  list(options: { after?: string; limit?: number } = {}): AgentTokenUsage[] {
    if (!options || (options.after !== undefined && !valid(options.after)) || !integer(options.limit ?? 100) || (options.limit ?? 100) < 1 || (options.limit ?? 100) > 100)
      throw Error('Invalid token listing');
    return this.db
      .prepare('SELECT call_id FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id>? ORDER BY call_id LIMIT ?')
      .all(...this.args(), options.after ?? '', options.limit ?? 100)
      .map(row => this.row(String(row.call_id))!);
  }
  /** Outstanding call metadata for a fixed run; caller must authorize aggregate access. */
  listOutstanding(options: { after?: string; limit?: number } = {}): AgentTokenUsage[] {
    if (!options || (options.after !== undefined && !valid(options.after)) || !integer(options.limit ?? 100) || (options.limit ?? 100) < 1 || (options.limit ?? 100) > 100)
      throw Error('Invalid token listing');
    return this.db
      .prepare("SELECT call_id,reserved,used FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id>? AND status='reserved' ORDER BY call_id LIMIT ?")
      .all(...this.args(), options.after ?? '', options.limit ?? 100)
      .map(row => {
        if (!valid(row.call_id) || !integer(row.reserved) || Number(row.reserved) < 1 || row.used !== null) throw Error('Invalid token reservation data');
        return { callId: row.call_id, reserved: Number(row.reserved), used: null, status: 'reserved' as const };
      });
  }
  summary(): { limit: number; committed: number; reserved: number } {
    const config = this.db.prepare('SELECT max_tokens FROM agent_token_budgets WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (config && Number(config.max_tokens) !== this.maxTokens) throw Error('Token budget conflict');
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN status='settled' THEN used ELSE 0 END),0) AS committed,COALESCE(SUM(CASE WHEN status='reserved' THEN reserved ELSE 0 END)," +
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
          '0) AS reserved FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=?'
      )
      .get(...this.args());
    return { limit: this.maxTokens, committed: Number(row?.committed), reserved: Number(row?.reserved) };
  }
  costSummary(): { currency: string; limit: number; committed: number; reserved: number } {
    if (!this.cost) throw Error('Cost budget unavailable');
    const config = this.db.prepare('SELECT currency,max_micros FROM agent_cost_budgets WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
    if (config && (config.currency !== this.cost.currency || Number(config.max_micros) !== this.cost.maxMicros)) throw Error('Cost budget conflict');
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN status='settled' THEN used ELSE 0 END),0) AS committed,COALESCE(SUM(CASE WHEN status='reserved' THEN reserved ELSE 0 END)," +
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
          '0) AS reserved FROM agent_cost_calls WHERE tenant_id=? AND agent_id=? AND run_id=?'
      )
      .get(...this.args());
    return { currency: this.cost.currency, limit: this.cost.maxMicros, committed: Number(row?.committed), reserved: Number(row?.reserved) };
  }
  getCost(callId: string): AgentCostUsage | undefined {
    if (!valid(callId)) throw Error('Invalid cost call');
    const { currency } = this.costSummary(),
      row = this.db.prepare('SELECT reserved,used,status FROM agent_cost_calls WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id=?').get(...this.args(), callId);
    return row ? { callId, currency, reserved: Number(row.reserved), used: row.used === null ? null : Number(row.used), status: row.status as AgentCostUsage['status'] } : undefined;
  }
  reserve(callId: string, amount: number, costMicros?: number, binding?: AgentSharedCostBinding): AgentTokenUsage {
    if (
      !valid(callId) ||
      !integer(amount) ||
      amount < 1 ||
      amount > this.maxTokens ||
      (this.cost ? !integer(costMicros) || costMicros < 1 || costMicros > this.cost.maxMicros : costMicros !== undefined)
    )
      throw Error('Invalid token reservation');
    return this.transaction(() => {
      this.config();
      this.sharedBinding(binding);
      if (this.row(callId)) throw Error('Token call already exists');
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
      if (Number(count?.n) >= 10000) throw Error('Token call quota exceeded');
      const breach = this.db.prepare("SELECT 1 AS found FROM agent_token_calls WHERE tenant_id=? AND agent_id=? AND run_id=? AND status='settled' AND used>reserved LIMIT 1").get(...this.args());
      if (breach) throw Error('Token provider limit violated');
      const totals = this.summary();
      if (totals.committed + totals.reserved + amount > this.maxTokens) throw Error('Token budget exhausted');
      if (this.cost) {
        const over = this.db.prepare("SELECT 1 FROM agent_cost_calls WHERE tenant_id=? AND agent_id=? AND run_id=? AND status='settled' AND used>reserved LIMIT 1").get(...this.args());
        if (over) throw Error('Cost provider limit violated');
        const totals = this.costSummary();
        if (totals.committed + totals.reserved + costMicros! > this.cost.maxMicros) throw Error('Cost budget exhausted');
        this.db.prepare("INSERT INTO agent_cost_calls VALUES (?,?,?,?,?,NULL,'reserved')").run(...this.args(), callId, costMicros!);
      }
      this.db.prepare("INSERT INTO agent_token_calls VALUES (?,?,?,?,?,NULL,'reserved')").run(...this.args(), callId, amount);
      return this.row(callId)!;
    });
  }
  private settleCost(callId: string, usedMicros: number | undefined): void {
    if (this.cost) {
      if (!integer(usedMicros) || usedMicros > 100000000000) throw Error('Invalid cost usage');
      const result = this.db
        .prepare("UPDATE agent_cost_calls SET status='settled',used=? WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id=? AND status='reserved'")
        .run(usedMicros, ...this.args(), callId);
      if (result.changes !== 1) throw Error('Invalid cost call state');
    } else if (usedMicros !== undefined) throw Error('Invalid cost usage');
  }
  settle(callId: string, used: number, usedMicros?: number): AgentTokenUsage {
    if (!valid(callId) || !integer(used) || used > 1000000000) throw Error('Invalid token usage');
    return this.transaction(() => {
      this.config();
      const row = this.row(callId);
      if (!row || row.status !== 'reserved') throw Error('Invalid token call state');
      this.settleCost(callId, usedMicros);
      this.db.prepare("UPDATE agent_token_calls SET status='settled',used=? WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id=?").run(used, ...this.args(), callId);
      return this.row(callId)!;
    });
  }
  /** Host must stop the old worker and establish actual provider usage before reconciling. */
  reconcile(callId: string, used: number, usedMicros?: number, binding?: AgentSharedCostBinding): AgentTokenUsage {
    return this.reconcileDecision(callId, used, usedMicros, undefined, binding);
  }
  /** Record a host-verified decision and its evidence in the same transaction as usage. */
  reconcileWithEvidence(callId: string, used: number, usedMicros: number | undefined, evidence: AgentBudgetReconciliationEvidence, binding?: AgentSharedCostBinding): AgentTokenUsage {
    if (!evidence || !valid(evidence.principalId) || !valid(evidence.reference)) throw Error('Invalid budget reconciliation evidence');
    return this.reconcileDecision(callId, used, usedMicros, { principalId: evidence.principalId, reference: evidence.reference }, binding);
  }
  private reconcileDecision(callId: string, used: number, usedMicros?: number, evidence?: AgentBudgetReconciliationEvidence, binding?: AgentSharedCostBinding): AgentTokenUsage {
    if (!valid(callId) || !integer(used) || used > 1000000000) throw Error('Invalid token usage');
    return this.transaction(() => {
      const run = this.db.prepare('SELECT status FROM agent_runs WHERE tenant_id=? AND agent_id=? AND run_id=?').get(...this.args());
      if (run?.status !== 'uncertain') throw Error('Run is not uncertain');
      this.config();
      this.sharedBinding(binding);
      const row = this.row(callId);
      if (!row || row.status !== 'reserved') throw Error('Invalid token call state');
      this.settleCost(callId, usedMicros);
      this.db.prepare("UPDATE agent_token_calls SET status='settled',used=? WHERE tenant_id=? AND agent_id=? AND run_id=? AND call_id=?").run(used, ...this.args(), callId);
      if (evidence) {
        const now = this.clock();
        if (!integer(now)) throw Error('Invalid clock');
        this.db
          .prepare('INSERT INTO agent_budget_reconciliations (tenant_id,agent_id,run_id,call_id,principal_id,reference,used_tokens,used_cost_micros,currency,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .run(...this.args(), callId, evidence.principalId, evidence.reference, used, usedMicros ?? null, this.cost?.currency ?? null, now);
      }
      return this.row(callId)!;
    }, false);
  }
  /** Caller must authorize access to this run's evidence before listing. */
  reconciliationHistory(options: { after?: number; limit?: number } = {}): AgentBudgetReconciliationEvent[] {
    const after = options?.after ?? 0,
      limit = options?.limit ?? 100;
    if (!options || !integer(after) || !integer(limit) || limit < 1 || limit > 100) throw Error('Invalid budget reconciliation listing');
    return this.db
      .prepare(
        'SELECT id,call_id,principal_id,reference,used_tokens,used_cost_micros,currency,' +
          'recorded_at FROM agent_budget_reconciliations WHERE tenant_id=? AND agent_id=? AND run_id=? AND id>? ORDER BY id LIMIT ' +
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
      .all(...this.args(), after, limit)
      .map(row => ({
        id: Number(row.id),
        callId: String(row.call_id),
        principalId: String(row.principal_id),
        reference: String(row.reference),
        usedTokens: Number(row.used_tokens),
        usedCostMicros: row.used_cost_micros === null ? null : Number(row.used_cost_micros),
        currency: row.currency === null ? null : String(row.currency),
        recordedAt: Number(row.recorded_at)
      }));
  }
}
export type { Options as AgentTokenBudgetOptions };
