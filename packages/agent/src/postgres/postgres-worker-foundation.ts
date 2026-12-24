import { PostgresAgentRunLifecycleFoundation } from './postgres-run-lifecycle-foundation.js';
import type { AgentRunScope, DurableAgentRun } from '../runs/durable-runs.js';
import type { AgentDefinitionVersion } from '../persistent-definitions.js';
import { isIdentifier } from '../validation.js';
import { watchLease } from './lease-clock.js';

type Outcome = 'succeeded' | 'failed' | 'stopped' | 'uncertain' | { status: 'approval_required'; actionId: string } | { status: 'delegation_expired'; grantId: string; revision: number };
type Options = {
  runs: PostgresAgentRunLifecycleFoundation;
  definitions: {
    get: (tenantId: string, agentId: string) => AgentDefinitionVersion | undefined | Promise<AgentDefinitionVersion | undefined>;
    getWithSignal?: (tenantId: string, agentId: string, signal: AbortSignal) => AgentDefinitionVersion | undefined | Promise<AgentDefinitionVersion | undefined>;
  };
  workerId: string;
  leaseMs: number;
  pollMs: number;
  authorizeStart: (run: DurableAgentRun, definition: AgentDefinitionVersion) => boolean | Promise<boolean>;
  authorizeStartWithSignal?: (run: DurableAgentRun, definition: AgentDefinitionVersion, signal: AbortSignal) => boolean | Promise<boolean>;
  startupCallbackTimeoutMs?: number;
  maxPendingStartupCallbacks?: number;
  maxPendingExecutions?: number;
  execute: (run: DurableAgentRun, context: { signal: AbortSignal; assertLease: () => void; assertLeaseAsync: () => Promise<void> }) => Promise<Outcome>;
};
const id = isIdentifier;
/** Internal integration only. Hosts must provision database timeouts and authorize all operations. */
export class PostgresAgentWorkerFoundation {
  private readonly options: Options;
  private readonly startupTimeout: number;
  private readonly maxStartup: number;
  private readonly maxExecutions: number;
  private startupInFlight = 0;
  private executionInFlight = 0;
  constructor(options: Options) {
    if (
      !options ||
      !(options.runs instanceof PostgresAgentRunLifecycleFoundation) ||
      !options.definitions ||
      typeof options.definitions.get !== 'function' ||
      (options.definitions.getWithSignal !== undefined && typeof options.definitions.getWithSignal !== 'function') ||
      !id(options.workerId) ||
      !Number.isSafeInteger(options.leaseMs) ||
      options.leaseMs < 100 ||
      options.leaseMs > 3600000 ||
      !Number.isSafeInteger(options.pollMs) ||
      options.pollMs < 10 ||
      options.pollMs * 3 > options.leaseMs ||
      typeof options.authorizeStart !== 'function' ||
      (options.authorizeStartWithSignal !== undefined && typeof options.authorizeStartWithSignal !== 'function') ||
      typeof options.execute !== 'function' ||
      (options.startupCallbackTimeoutMs === undefined) !== (options.maxPendingStartupCallbacks === undefined) ||
      (options.startupCallbackTimeoutMs !== undefined && (!Number.isInteger(options.startupCallbackTimeoutMs) || options.startupCallbackTimeoutMs < 100 || options.startupCallbackTimeoutMs > 30000)) ||
      (options.maxPendingStartupCallbacks !== undefined &&
        (!Number.isInteger(options.maxPendingStartupCallbacks) || options.maxPendingStartupCallbacks < 1 || options.maxPendingStartupCallbacks > 100)) ||
      (options.maxPendingExecutions !== undefined && (!Number.isInteger(options.maxPendingExecutions) || options.maxPendingExecutions < 1 || options.maxPendingExecutions > 100))
    )
      throw Error('Invalid shared agent worker');
    this.options = {
      ...options,
      definitions: {
        get: options.definitions.get.bind(options.definitions),
        ...(options.definitions.getWithSignal !== undefined ? { getWithSignal: options.definitions.getWithSignal.bind(options.definitions) } : {})
      }
    };
    this.startupTimeout = options.startupCallbackTimeoutMs ?? 30000;
    this.maxStartup = options.maxPendingStartupCallbacks ?? 10;
    this.maxExecutions = options.maxPendingExecutions ?? 1;
  }
  usesRegistry(runs: PostgresAgentRunLifecycleFoundation): boolean {
    return this.options.runs === runs;
  }
  private async startup<T>(operation: (signal: AbortSignal) => T | Promise<T>, parent?: AbortSignal): Promise<T> {
    if (parent?.aborted || this.startupInFlight >= this.maxStartup) throw Error('Agent startup callback unavailable');
    const controller = new AbortController(),
      signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    this.startupInFlight++;
    const task = Promise.resolve().then(() => {
      if (signal.aborted) throw Error('Agent startup callback unavailable');
      return operation(signal);
    });
    void task.then(
      () => this.startupInFlight--,
      () => this.startupInFlight--
    );
    let abort = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(Error('Agent startup callback unavailable'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    const timer = setTimeout(() => controller.abort(), this.startupTimeout);
    try {
      const result = await Promise.race([task, cancelled]);
      if (signal.aborted) throw Error('Agent startup callback unavailable');
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  private async database<T>(operation: (signal: AbortSignal) => Promise<T>, message: string, parent?: AbortSignal): Promise<T> {
    try {
      return await this.startup(operation, parent);
    } catch (error) {
      if (error instanceof Error && error.message === 'Agent startup callback unavailable') throw Error(message, { cause: error });
      throw error;
    }
  }
  async runOnce(scope: AgentRunScope, runId: string, parent?: AbortSignal): Promise<DurableAgentRun> {
    if (!scope || !id(scope.tenantId) || !id(scope.agentId) || !id(runId) || (parent !== undefined && !(parent instanceof AbortSignal))) throw Error('Invalid run scope');
    if (parent?.aborted) throw Error('Agent worker stopped');
    if (this.executionInFlight >= this.maxExecutions) throw Error('Agent execution capacity unavailable');
    this.executionInFlight++;
    let executionStarted = false;
    try {
      const safe = { tenantId: scope.tenantId, agentId: scope.agentId },
        { runs, definitions, workerId, leaseMs, pollMs, authorizeStart, execute } = this.options;
      const lookup = (signal: AbortSignal) => (definitions.getWithSignal ? definitions.getWithSignal(safe.tenantId, safe.agentId, signal) : definitions.get(safe.tenantId, safe.agentId));
      let run = await this.database(() => runs.get(safe, runId), 'Shared run read unavailable', parent);
      if (!run || run.archived || run.status !== 'queued') throw Error('Run unavailable');
      const selected = await this.startup(lookup, parent);
      if (!selected || selected.version !== run.definitionVersion || !selected.manifest.lifecycle.enabled || selected.manifest.tenantId !== safe.tenantId || selected.manifest.agentId !== safe.agentId)
        throw Error('Agent definition unavailable');
      const definition = structuredClone(selected);
      const matches = (latest: AgentDefinitionVersion | undefined) =>
        !!latest &&
        latest.version === definition.version &&
        latest.manifest.lifecycle.enabled &&
        latest.manifest.tenantId === safe.tenantId &&
        latest.manifest.agentId === safe.agentId &&
        latest.manifest.servicePrincipalId === definition.manifest.servicePrincipalId;
      const authorize = (current: DurableAgentRun, signal: AbortSignal) =>
        this.options.authorizeStartWithSignal
          ? this.options.authorizeStartWithSignal(structuredClone(current), structuredClone(definition), signal)
          : authorizeStart(structuredClone(current), structuredClone(definition));
      if ((await this.startup(signal => authorize(run!, signal), parent)) !== true) throw Error('Agent run forbidden');
      if (!matches(await this.startup(lookup, parent))) throw Error('Agent definition changed');
      await this.database(() => runs.assertExecutionStoresReady(), 'Shared run stores unavailable', parent);
      const revision = run.revision,
        claimed = performance.now();
      run = await this.database(
        signal => runs.claim(safe, runId, revision, workerId, leaseMs, definition.manifest.quotas.maxConcurrentRuns, definition.manifest.quotas.maxRunsPerDay, signal),
        'Shared claim outcome uncertain',
        parent
      );
      const token = run.leaseToken!,
        controller = new AbortController(),
        stop = () => controller.abort();
      if (parent?.aborted) stop();
      else parent?.addEventListener('abort', stop, { once: true });
      let lost = false,
        pulsing: Promise<void> | undefined;
      const waitActive = <T>(operation: () => T | Promise<T>): Promise<T> => {
        const signal = controller.signal;
        if (signal.aborted) return Promise.reject(Error('Agent run lease unavailable'));
        return new Promise<T>((resolve, reject) => {
          const abort = () => {
              cleanup();
              reject(Error('Agent run lease unavailable'));
            },
            cleanup = () => signal.removeEventListener('abort', abort);
          signal.addEventListener('abort', abort, { once: true });
          Promise.resolve()
            .then(() => {
              if (signal.aborted) throw Error('Agent run lease unavailable');
              return operation();
            })
            .then(
              value => {
                cleanup();
                if (signal.aborted) reject(Error('Agent run lease unavailable'));
                else resolve(value);
              },
              error => {
                cleanup();
                reject(error);
              }
            );
        });
      };
      const assertLeaseAsync = async () => {
        if (!(await waitActive(() => runs.holds(safe, runId, token)))) throw Error('Agent run lease unavailable');
        if (!matches(await this.startup(lookup, controller.signal)) || !(await waitActive(() => runs.holds(safe, runId, token)))) throw Error('Agent run lease unavailable');
      };
      const pulse = async () => {
        try {
          await assertLeaseAsync();
          const current = await runs.get(safe, runId);
          if (!current || current.leaseToken !== token || controller.signal.aborted) throw Error('Agent run lease unavailable');
          const asked = performance.now();
          await runs.renew(safe, runId, current.revision, token, leaseMs);
          clock.renewed(asked);
        } catch {
          lost = true;
          controller.abort();
        }
      };
      const timer = setInterval(() => {
          if (!pulsing)
            pulsing = pulse().finally(() => {
              pulsing = undefined;
            });
        }, pollMs),
        clock = watchLease(claimed, leaseMs, () => {
          lost = true;
          controller.abort();
        }),
        deadline = setTimeout(() => controller.abort(), definition.manifest.lifecycle.runTimeoutMs);
      let outcome: Outcome = 'uncertain',
        pendingLease = false;
      try {
        if ((await this.startup(signal => authorize(run!, signal), controller.signal)) !== true) throw Error('Agent run forbidden');
        await assertLeaseAsync();
        const operation = Promise.resolve().then(() =>
          execute(structuredClone(run!), {
            signal: controller.signal,
            assertLease: () => {
              throw Error('Use asynchronous lease check for shared runs');
            },
            assertLeaseAsync
          })
        );
        executionStarted = true;
        void operation.then(
          () => this.executionInFlight--,
          () => this.executionInFlight--
        );
        const wrapped = operation.then(
          value => ({ kind: 'value' as const, value }),
          () => ({ kind: 'error' as const })
        );
        let abort = () => {};
        const cancelled = new Promise<{ kind: 'aborted' }>(resolve => {
          abort = () => resolve({ kind: 'aborted' });
          if (controller.signal.aborted) abort();
          else controller.signal.addEventListener('abort', abort, { once: true });
        });
        let result = await Promise.race([wrapped, cancelled]);
        controller.signal.removeEventListener('abort', abort);
        if (result.kind === 'aborted') {
          let grace: ReturnType<typeof setTimeout> | undefined;
          try {
            result = await Promise.race([
              wrapped,
              new Promise<{ kind: 'aborted' }>(resolve => {
                grace = setTimeout(() => resolve({ kind: 'aborted' }), Math.min(1000, Math.max(100, pollMs)));
              })
            ]);
          } finally {
            if (grace !== undefined) clearTimeout(grace);
          }
        }
        if (result.kind === 'value') {
          const value = result.value;
          if (value === 'succeeded' || value === 'failed') await assertLeaseAsync();
          if (typeof value === 'string' && ['succeeded', 'failed', 'stopped', 'uncertain'].includes(value)) outcome = value;
          else if (value && typeof value === 'object' && value.status === 'approval_required' && id(value.actionId)) outcome = { status: 'approval_required', actionId: value.actionId };
          else if (value && typeof value === 'object' && value.status === 'delegation_expired' && id(value.grantId) && Number.isSafeInteger(value.revision) && value.revision > 0)
            outcome = { status: 'delegation_expired', grantId: value.grantId, revision: value.revision };
        }
      } catch {
        outcome = 'uncertain';
      } finally {
        clearInterval(timer);
        clock.stop();
        clearTimeout(deadline);
        parent?.removeEventListener('abort', stop);
        const pending = pulsing;
        if (pending) {
          let grace: ReturnType<typeof setTimeout> | undefined;
          try {
            const completed = await Promise.race([
              pending.then(() => true),
              new Promise<boolean>(resolve => {
                grace = setTimeout(() => resolve(false), Math.min(1000, Math.max(100, pollMs)));
              })
            ]);
            if (!completed) {
              pendingLease = true;
              lost = true;
              controller.abort();
            }
          } finally {
            if (grace !== undefined) clearTimeout(grace);
          }
        }
      }
      if (pendingLease) throw Error('Shared lease renewal uncertain');
      const current = await this.database(() => runs.get(safe, runId), 'Shared run read unavailable');
      if (!current || current.leaseToken !== token || current.leaseOwner !== workerId) throw Error('Agent run lease lost');
      if (lost || controller.signal.aborted) outcome = ['pause_requested', 'cancel_requested'].includes(current.status) && outcome === 'stopped' ? 'stopped' : 'uncertain';
      if (typeof outcome === 'object') {
        if (!lost && current.status === 'running') {
          const wait = outcome;
          try {
            return await this.database(
              () =>
                wait.status === 'approval_required'
                  ? runs.pauseForApproval(safe, runId, current.revision, token, wait.actionId)
                  : runs.pauseForDelegation(safe, runId, current.revision, token, wait.grantId, wait.revision),
              'Shared wait outcome uncertain'
            );
          } catch (error) {
            if (error instanceof Error && error.message === 'Shared wait outcome uncertain') throw error;
            outcome = 'uncertain';
          }
        } else outcome = 'uncertain';
      }
      if (outcome === 'stopped' && !['pause_requested', 'cancel_requested'].includes(current.status)) outcome = 'uncertain';
      const finalOutcome = outcome;
      return await this.database(() => runs.settle(safe, runId, current.revision, token, finalOutcome), 'Shared settlement outcome uncertain');
    } finally {
      if (!executionStarted) this.executionInFlight--;
    }
  }
}
