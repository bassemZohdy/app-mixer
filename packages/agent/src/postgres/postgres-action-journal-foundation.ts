import { createHash, randomUUID } from 'node:crypto';
import { actionJSON, type AgentAction, type AgentActionPage, type ActionReconciliationEvidence, type ActionVerification, type ActionVerificationRequest } from '../runs/action-journal.js';
import type { AgentRunScope } from '../runs/durable-runs.js';
import { isIdentifier } from '../validation.js';
import { AgentError } from '../errors.js';

type Query = (sql: string, args: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
type Options = { scope: AgentRunScope; runId: string; leaseToken: string; query: Query; transaction: <T>(operation: (query: Query) => Promise<T>) => Promise<T> };
const id = isIdentifier;
const states = ['ready', 'dispatching', 'uncertain', 'succeeded', 'failed'];
function metadata(row: Record<string, unknown>): AgentAction {
  const attempts = Number(row.attempts),
    maxAttempts = Number(row.max_attempts);
  if (
    !id(row.action_id) ||
    !id(row.operation_id) ||
    !id(row.idempotency_key) ||
    typeof row.status !== 'string' ||
    !states.includes(row.status) ||
    !Number.isSafeInteger(attempts) ||
    attempts < 0 ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > 20 ||
    attempts > maxAttempts
  )
    throw Error('Invalid shared action data');
  return { actionId: row.action_id, operationId: row.operation_id, idempotencyKey: row.idempotency_key, status: row.status as AgentAction['status'], attempts, maxAttempts };
}

/** Internal shared-run integration work; not exported or connected to a worker. Host supplies authorization and downstream idempotency. */
export class PostgresAgentActionJournalFoundation {
  private readonly scope: AgentRunScope;
  private readonly runId: string;
  private readonly token: string;
  private readonly query: Query;
  private readonly transaction: Options['transaction'];
  constructor(options: Options) {
    if (
      !options ||
      !options.scope ||
      !id(options.scope.tenantId) ||
      !id(options.scope.agentId) ||
      !id(options.runId) ||
      !id(options.leaseToken) ||
      typeof options.query !== 'function' ||
      typeof options.transaction !== 'function'
    )
      throw Error('Invalid shared action journal configuration');
    this.scope = { tenantId: options.scope.tenantId, agentId: options.scope.agentId };
    this.runId = options.runId;
    this.token = options.leaseToken;
    this.query = options.query;
    this.transaction = options.transaction;
  }
  isBoundTo(scope: AgentRunScope, runId: string): boolean {
    return !!scope && scope.tenantId === this.scope.tenantId && scope.agentId === this.scope.agentId && runId === this.runId;
  }
  matchesLease(scope: AgentRunScope, runId: string, token: string): boolean {
    return this.isBoundTo(scope, runId) && this.token === token;
  }
  matchesDatabase(query: Query, transaction: Options['transaction']): boolean {
    return query === this.query && transaction === this.transaction;
  }
  sharesDatabase(peer: { matchesDatabase: (query: Query, transaction: Options['transaction']) => boolean }): boolean {
    return !!peer && typeof peer.matchesDatabase === 'function' && peer.matchesDatabase(this.query, this.transaction);
  }
  private args(): [string, string, string] {
    return [this.scope.tenantId, this.scope.agentId, this.runId];
  }
  async initialize(): Promise<void> {
    await this.transaction(async query => {
      await query(
        'CREATE TABLE IF NOT EXISTS app_mixer_shared_actions (tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,run_id TEXT NOT NULL,action_id TEXT NOT NULL,operation_id TEXT NOT NULL,' +
          'input_json TEXT NOT NULL,input_hash TEXT NOT NULL,idempotency_key TEXT NOT NULL UNIQUE,status TEXT NOT NULL,attempts INTEGER NOT NULL,max_attempts INTEGER NOT NULL,result_json TEXT,' +
          'authority TEXT,PRIMARY KEY(tenant_id,agent_id,run_id,action_id),FOREIGN KEY(tenant_id,agent_id,run_id) REFERENCES app_mixer_shared_runs(tenant_id,agent_id,' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          'run_id))',
        []
      );
      await query(
        "CREATE INDEX IF NOT EXISTS app_mixer_shared_actions_recovery ON app_mixer_shared_actions(tenant_id,agent_id,(run_id COLLATE \"C\")) WHERE status IN ('dispatching','uncertain')",
        []
      );
      await query(
        'CREATE TABLE IF NOT EXISTS app_mixer_shared_action_reconciliations (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id TEXT NOT NULL,agent_id TEXT NOT NULL,' +
          'run_id TEXT NOT NULL,action_id TEXT NOT NULL,principal_id TEXT NOT NULL,reference TEXT NOT NULL,outcome TEXT NOT NULL,method TEXT NOT NULL,recorded_at BIGINT NOT NULL,' +
          'FOREIGN KEY(tenant_id,agent_id,run_id,action_id) REFERENCES app_mixer_shared_actions(tenant_id,agent_id,run_id,' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          'action_id))',
        []
      );
      await query('CREATE INDEX IF NOT EXISTS app_mixer_shared_action_reconciliation_scope ON app_mixer_shared_action_reconciliations(tenant_id,agent_id,run_id,id)', []);
      await query(
        'CREATE OR REPLACE FUNCTION app_mixer_shared_action_reconciliation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ' +
          "RAISE EXCEPTION 'Shared action reconciliation history is immutable'; END $$",
        []
      );
      await query(
        'DO $$ BEGIN CREATE TRIGGER app_mixer_shared_action_reconciliation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_mixer_shared_action_reconciliations FOR EACH STATEMENT EXECUTE ' +
          'FUNCTION app_mixer_shared_action_reconciliation_immutable(); EXCEPTION WHEN duplicate_object THEN NULL; END ' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '' +
          '$$',
        []
      );
    });
  }
  private async run(query: Query, lease: boolean): Promise<Record<string, unknown>> {
    const row = (await query('SELECT status,revision,lease_token,lease_until,definition_version FROM app_mixer_shared_runs WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 FOR UPDATE', this.args()))
      .rows[0];
    const now = Number((await query('SELECT (extract(epoch from clock_timestamp())*1000)::bigint AS now', [])).rows[0]?.now),
      until = Number(row?.lease_until),
      revision = Number(row?.revision);
    if (!row || !Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(revision) || revision < 1) throw Error('Shared run unavailable');
    if (lease && (row.status !== 'running' || row.lease_token !== this.token || row.lease_until === null || !Number.isSafeInteger(until) || now >= until)) throw Error('Action lease unavailable');
    if (!lease && row.status !== 'uncertain') throw Error('Run is not uncertain');
    return { ...row, now };
  }
  private async row(query: Query, actionId: string): Promise<Record<string, unknown> | undefined> {
    return (await query('SELECT * FROM app_mixer_shared_actions WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4 FOR UPDATE', [...this.args(), actionId])).rows[0];
  }
  async get(actionId: string): Promise<AgentAction | undefined> {
    if (!id(actionId)) throw Error('Invalid action');
    const row = (
      await this.query('SELECT action_id,operation_id,idempotency_key,status,attempts,max_attempts FROM app_mixer_shared_actions WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4', [
        ...this.args(),
        actionId
      ])
    ).rows[0];
    return row ? metadata(row) : undefined;
  }
  async list(options: { after?: string; limit?: number; status?: AgentAction['status'] } = {}): Promise<AgentActionPage> {
    if (
      !options ||
      typeof options !== 'object' ||
      (options.after !== undefined && !id(options.after)) ||
      !Number.isSafeInteger(options.limit ?? 50) ||
      (options.limit ?? 50) < 1 ||
      (options.limit ?? 50) > 100 ||
      (options.status !== undefined && !states.includes(options.status))
    )
      throw Error('Invalid action listing');
    const limit = options.limit ?? 50,
      rows = (
        await this.query(
          'SELECT action_id,operation_id,idempotency_key,status,attempts,' +
            'max_attempts FROM app_mixer_shared_actions WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id COLLATE "C">$4 AND ($5::text IS NULL OR status=$5) ORDER BY action_id COLLATE ' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '' +
            '"C" LIMIT $6',
          [...this.args(), options.after ?? '', options.status ?? null, limit + 1]
        )
      ).rows,
      actions = rows.slice(0, limit).map(metadata);
    return { actions, ...(rows.length > limit ? { next: actions[actions.length - 1]!.actionId } : {}) };
  }
  async invoke(
    actionId: string,
    operationId: string,
    input: unknown,
    maxAttempts: number,
    dispatch: (input: unknown, key: string) => Promise<unknown>,
    requiresApproval = false,
    authority?: string
  ): Promise<unknown> {
    if (
      !id(actionId) ||
      !id(operationId) ||
      !Number.isSafeInteger(maxAttempts) ||
      maxAttempts < 1 ||
      maxAttempts > 20 ||
      typeof dispatch !== 'function' ||
      typeof requiresApproval !== 'boolean' ||
      (authority !== undefined && (typeof authority !== 'string' || authority.length < 1 || authority.length > 1024))
    )
      throw Error('Invalid action');
    const serialized = actionJSON(input),
      hash = createHash('sha256').update(serialized).digest('hex'),
      bound = authority ?? null;
    const asked = performance.now();
    const prepared = await this.transaction(async query => {
      const run = await this.run(query, true);
      let row = await this.row(query, actionId);
      if (!row) {
        const key = randomUUID();
        await query("INSERT INTO app_mixer_shared_actions VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ready',0,$9,NULL,$10)", [...this.args(), actionId, operationId, serialized, hash, key, maxAttempts, bound]);
        row = await this.row(query, actionId);
        if (!row) throw Error('Shared action unavailable');
      }
      const action = metadata(row);
      if (row.authority !== bound) throw Error('Action authority conflict');
      if (row.operation_id !== operationId || row.input_hash !== hash || row.input_json !== serialized || action.maxAttempts !== maxAttempts) throw Error('Action identity conflict');
      if (action.status === 'succeeded') {
        if (typeof row.result_json !== 'string') throw Error('Invalid shared action data');
        return { cached: true, result: row.result_json, key: action.idempotencyKey, leaseMs: 0 };
      }
      if (action.status !== 'ready' || action.attempts >= maxAttempts) throw Error('Action requires reconciliation');
      if (requiresApproval) {
        const approval = (
          await query(
            'SELECT operation_id,input_hash,input_json,definition_version,status,expires_at,' +
              'authority FROM app_mixer_shared_approvals WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND ' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              '' +
              'action_id=$4',
            [...this.args(), actionId]
          )
        ).rows[0];
        if (
          !approval ||
          approval.operation_id !== operationId ||
          approval.input_hash !== hash ||
          approval.input_json !== serialized ||
          Number(approval.definition_version) !== Number(run.definition_version) ||
          approval.status !== 'approved' ||
          Number(approval.expires_at) <= Number(run.now) ||
          approval.authority !== bound
        )
          throw new AgentError('conflict', 'Approval required');
      }
      await query("UPDATE app_mixer_shared_actions SET status='dispatching',attempts=attempts+1 WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4", [...this.args(), actionId]);
      return { cached: false, result: null, key: action.idempotencyKey, leaseMs: Number(run.lease_until) - Number(run.now) };
    });
    if (prepared.cached) return JSON.parse(prepared.result!);
    try {
      // The answer can come long after the commit, for example when a network partition heals, and another node may have repeated this action by then.
      if (performance.now() - asked >= prepared.leaseMs) throw Error('Action lease unavailable');
      const result = actionJSON(await dispatch(JSON.parse(serialized), prepared.key));
      await this.transaction(async query => {
        await this.run(query, true);
        const row = await this.row(query, actionId);
        if (!row || metadata(row).status !== 'dispatching') throw Error('Action state conflict');
        await query("UPDATE app_mixer_shared_actions SET status='succeeded',result_json=$5 WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4", [...this.args(), actionId, result]);
      });
      return JSON.parse(result);
    } catch (error) {
      try {
        await this.transaction(async query => {
          await this.run(query, true);
          const row = await this.row(query, actionId);
          if (row && metadata(row).status === 'dispatching')
            await query("UPDATE app_mixer_shared_actions SET status='uncertain' WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4", [...this.args(), actionId]);
        });
      } catch {}
      throw Error('Action outcome uncertain', { cause: error });
    }
  }
  async markUncertain(actionId: string): Promise<void> {
    if (!id(actionId)) throw Error('Invalid action');
    await this.transaction(async query => {
      await this.run(query, false);
      const row = await this.row(query, actionId);
      if (!row || metadata(row).status !== 'dispatching') throw Error('Invalid action state');
      await query("UPDATE app_mixer_shared_actions SET status='uncertain' WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4", [...this.args(), actionId]);
    });
  }
  async reconcileWith(
    actionId: string,
    verify: (request: ActionVerificationRequest) => Promise<ActionVerification>,
    evidence?: ActionReconciliationEvidence,
    signal?: AbortSignal
  ): Promise<ActionVerification['outcome']> {
    if (
      !id(actionId) ||
      typeof verify !== 'function' ||
      (signal !== undefined && !(signal instanceof AbortSignal)) ||
      (evidence !== undefined && (!evidence || !id(evidence.principalId) || !id(evidence.reference)))
    )
      throw Error('Invalid action verification');
    signal?.throwIfAborted();
    const proof = evidence ? { principalId: evidence.principalId, reference: evidence.reference } : undefined;
    const snapshot = await this.transaction(async query => {
      const run = await this.run(query, false),
        row = await this.row(query, actionId);
      if (!row || metadata(row).status !== 'uncertain' || typeof row.input_json !== 'string' || (row.authority !== null && typeof row.authority !== 'string')) throw Error('Invalid action state');
      return { revision: Number(run.revision), action: metadata(row), input: row.input_json, authority: row.authority as string | null };
    });
    const decision: unknown = await verify({
      scope: { ...this.scope },
      runId: this.runId,
      action: { ...snapshot.action },
      input: JSON.parse(snapshot.input),
      ...(snapshot.authority === null ? {} : { authority: snapshot.authority })
    });
    if (!decision || typeof decision !== 'object' || Array.isArray(decision)) throw Error('Invalid action verification');
    const d = decision as Record<string, unknown>,
      outcome = d.outcome;
    if (
      typeof outcome !== 'string' ||
      !['unknown', 'applied', 'not_applied', 'failed'].includes(outcome) ||
      Object.keys(d).some(k => k !== 'outcome' && k !== 'result') ||
      (outcome === 'applied' ? !Object.hasOwn(d, 'result') : Object.hasOwn(d, 'result'))
    )
      throw Error('Invalid action verification');
    const result = outcome === 'applied' ? actionJSON(d.result) : null;
    signal?.throwIfAborted();
    return this.transaction(async query => {
      const run = await this.run(query, false),
        row = await this.row(query, actionId),
        action = row && metadata(row);
      signal?.throwIfAborted();
      if (
        !row ||
        !action ||
        Number(run.revision) !== snapshot.revision ||
        action.status !== 'uncertain' ||
        action.attempts !== snapshot.action.attempts ||
        action.idempotencyKey !== snapshot.action.idempotencyKey ||
        row.input_json !== snapshot.input ||
        row.authority !== snapshot.authority
      )
        throw Error('Action verification stale');
      if (outcome === 'not_applied' && action.attempts >= action.maxAttempts) throw Error('Action attempts exhausted');
      if (outcome !== 'unknown') {
        await query('UPDATE app_mixer_shared_actions SET status=$5,result_json=$6 WHERE tenant_id=$1 AND agent_id=$2 AND run_id=$3 AND action_id=$4', [
          ...this.args(),
          actionId,
          outcome === 'applied' ? 'succeeded' : outcome === 'not_applied' ? 'ready' : 'failed',
          result
        ]);
        if (proof)
          await query(
            'INSERT INTO app_mixer_shared_action_reconciliations (tenant_id,agent_id,run_id,action_id,principal_id,reference,outcome,method,recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [...this.args(), actionId, proof.principalId, proof.reference, outcome, 'verifier', Number(run.now)]
          );
      }
      signal?.throwIfAborted();
      return outcome as ActionVerification['outcome'];
    });
  }
}
