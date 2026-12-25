# Evidence lane notes

Detail moved out of `TODO.md` so each task stays within the 4-line schema. Each section holds what a task's old `In repo:`, `Checked with evidence:` and `Blocked on:` lines said. The boxes themselves live in `docs/acceptance-checklists.md`.

## TASK-024

- In repo: done: every catalog component is in the shared fixtures (TASK-042) and web, React Native, Flutter and Angular all replay the six of them (TASK-049, TASK-050; the component-by-adapter table is in docs/a2ui-renderer.md#cross-adapter-fixture-parity)
- Blocked on: Android and iOS devices for React Native tests beyond the nested-binding, rejection and bound-field-action cases; devices for Flutter layout, typography and accessibility parity against the web reference

## TASK-025

- Checked with evidence: the full SDK integration with a third-party package built outside the repository (third-party-extension.test.mjs, ported from the hardening branch on 2026-11-26; 1 of 2 boxes)
- Blocked on: the production environment; revocation latency under load and the behaviour during a database outage are measured locally and in CI (two nodes, 32 concurrent checks, the failover drill; postgres-extension-approval-operations.test.mjs), the box needs the same measurement in production

## TASK-027

- Checked with evidence: the migration of clients older than the IndexedDB version fence (offline-legacy-clients.test.mjs)
- In repo: done: TASK-044 (the browser-side stores are inventoried in docs/offline-queue.md#rollback-anchor; both web stores bind a partition digest into anchored v2 counters and detect deletion and substitution on the next open, read or write; the P2-04 box is checked) and TASK-051 (the restore test characterizes the four PostgreSQL offline stores: every acknowledgement given after the backup is undone without detection); and TASK-052 (ADR 0013 anchors the executions and recovery stores; request keys and slots stay unanchored on purpose)
- Run on an Android emulator and an iOS simulator (2026-12-25): offline provisioning of a never-online device, eviction by the browser, and backup and restore; the runs are linked in docs/acceptance-checklists.md
- Blocked on: the owner's decision whether these runs count as device logs, or the same scenarios on phones; production identity for shared request keys

## TASK-028

- In repo: done: TASK-045 (ADR 0012 refuses a general definition-migration registry and records how a version 3 ships) and TASK-046 (`PostgresPromotionSigningAudit` with an operator credential, an append-only service role and a key holder refused; both P2-05 boxes are checked)
- Checked with evidence: a larger, online migration with writers active (`migrateOnline`, 200,000 records with four processes writing, 2026-12-25)
- Blocked on: production; production authorization of promotion

## TASK-029

- Checked with evidence: distributed run-quota enforcement across nodes (postgres-run-quota-nodes.test.mjs)
- Blocked on: production identity for administrators and service principals

## TASK-030

- Checked with evidence: the shared PostgreSQL run registry (postgres-run-nodes.test.mjs, postgres-run-lifecycle-foundation.test.mjs) and the safe replay of external effects (postgres-run-github-provider.test.mjs against GitHub's REST API, 2026-12-24)
- Done outside production: a worker crash, a rollout, a killed node and a node cut off from the network, in kind (`run-supervisor.sh`, `node-failure.sh`)
- Blocked on: production scheduling of workers and coordination between nodes including node failure

## TASK-031

- Checked with evidence: the provider list (2 of 3 boxes)
- In repo: done: GitHub has delivered through a tunnel, and GitLab, Sentry and Svix deliver from their own servers every week (`.github/workflows/webhook-servers.yml`)
- Blocked on: provider accounts; a live or sandbox delivery, including a retry, captured for each of the nine adapters that have not yet delivered: Shopify, Stripe, Slack, Twilio, Linear, PagerDuty, Paddle, Discord and SendGrid. For Paddle, change something real in a sandbox account: the events of its simulator are refused on purpose

## TASK-032

- In repo: done: GitHub's REST API passed the conformance run and a recovery from a real ambiguous timeout on 2026-12-24 (docs/agent-action-journal.md#ambiguous-outcomes-at-an-external-provider)
- Blocked on: production scheduling of the recovery worker and production storage; the owner's list of the providers the agents may call, and an account or a sandbox for the conformance run of each

## TASK-033

- Prepared for the owner: docs/plans/memory-evaluation-review.md, with a proposal for each of the four decisions (labels, mix, embedding model, thresholds) and six embedding models measured on 2026-12-25
- Blocked on: the owner's decisions on that sheet; production deployment of the chosen per-tenant indexes and measurement at production sizes

## TASK-034

- Done outside production: automatic failover of the revocation and audit stores, with detection time (`postgres-failover.yml`, 2026-12-25)
- Blocked on: the target environment; the same failover on its database, the target's certificate issuer and trust distribution, and the production identity provider checked against docs/jwt-capability-auth.md#identity-provider-requirements

## TASK-035

- Blocked on: production; transport and deployment integration of metrics and traces, alert delivery to a real on-call rotation and ticketing system, and a production Grafana instance importing deploy/observability/grafana-dashboard.json

## TASK-036

- Checked with evidence: disconnected replication (1 of 4 boxes)
- In repo: done: TASK-047 and FEAT-053 (ADR 0014: the agent stores accept anchors outside their database, as revocations, approvals, the audits and the release floor already did) and TASK-052 (ADR 0013: the offline executions and recovery stores do too; request keys and slots stay unanchored on purpose)
- Blocked on: production scheduling of the poller, anchors supplied for the stores that run in production, and production identity for source and target

## TASK-037

- Checked with evidence: broader admission enforcement (1 of 5 boxes)
- In repo: done: TASK-047 (see TASK-036); the Data Plane keeps its release-floor and revocation-epoch anchors on a PersistentVolumeClaim in the signed-jwt-tls-revocation-fresh-anchor-example overlay, enforced by the admission policy
- Blocked on: the target cluster; identity and certificate operations, a failover of the revocation and release-floor stores there (done outside production, see TASK-034), and the validation run (the OpenShift Local attempt stopped at 11 GB of node memory)

## TASK-038

- Blocked on: production delivery of requests and notices, and production identity for delegated users

## TASK-039

- Blocked on: production delivery of approval notices, and production identity for approvers

## TASK-040

- Checked with evidence: the shared cost budget across nodes (1 of 4 boxes)
- Blocked on: production; provider-side limits on each production provider (OpenAI-compatible providers are done), trace propagation and retention, and broader metrics and coordination

## TASK-041

- Checked with evidence: real provider contracts under crash (staged-s3-provider.test.mjs and action-s3-provider-crash.test.mjs against SeaweedFS, ported from the hardening branch on 2026-11-26; 1 of 3 boxes); weekly: PostgreSQL 14 to 17 with pgvector, Linux arm64
- Done outside production: a node cut off from the database, or from the whole network, in kind (`node-failure.sh`, 2026-12-24); runs across a database cluster that fails over by itself (`postgres-failover.yml`, 2026-12-25)
- Blocked on: production; managed stores, a node taken down in production, and an arm64 node pool
