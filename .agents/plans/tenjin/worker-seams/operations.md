# Operating requirements and release evidence

The on-call roles below describe responsibilities. Before the pilot, assign a named owner and backup to each role, record the alert destination, and test access to the relevant private logs and redacted ledgers. The first production rehearsal establishes numeric objectives against the pilot workload.

## Signals, alerts and first response

Use request counts and latency distributions by service, operation family and outcome. Record scheduler last-success time even on an empty scan. Compare pending work with actual progress over the same interval. Health means a handler can answer. Readiness tests the dependencies of the operation being requested. Operator probes are authenticated and disclose only status classes.

| On-call role and surface | Signal and alert condition | First response and isolation |
| --- | --- | --- |
| UI owner · SSR | Authenticated synthetic Registry and Experiments reads, render latency, Access validation errors and per-dependency failures. Page when a core journey exceeds its agreed error or latency budget. | Compare Access validation and Core read probes. Disable or degrade only the unavailable panel. Keep authenticated responses private. |
| Gateway owner · SDK | Discovery success, SDK status/error class by route family, latency, rejected proxy fallback. Alert on a failing pinned SDK probe or sustained error-budget burn. | Inspect the capability response and owning private entrypoint. Return the documented error. Preserve write ambiguity on timeout. |
| Core owner · D1 and relay | Transaction latency/errors, metric-batch throughput, DB size and growth, relay heartbeat, oldest unpublished age and dispatch progress. Alert on capacity headroom below the agreed reserve, a missed scan, or backlog older than the delivery objective. | Check D1 and Queue separately. Pause or reduce optional export/maintenance load before affecting interactive metadata. Resume leased publication using existing IDs. |
| Artifact owner · R2 and reconcile | Signing errors and latency by bucket, oldest completing/purge claim, missed reconcile scan, unresolved object/catalog mismatches. Alert after a claim expiry plus a completed scan without progress, or immediately on a broken registered-source pin. | Withhold the affected generation, compare intent with the immutable key and pause destructive work. Reissue authorized reads only for verified targets. |
| Integration owner · webhooks | Pending attempt age, receiver status class, retry and duplicate suppression counts, vault failures, DLQ count and oldest unreviewed entry. Alert on unreviewed dead letters, unreadable configured secrets, or oldest pending above the delivery objective. | Check Core, vault and receiver separately. Isolate a failing subscription. Review current approval and delivery receipt before audited replay. |
| Export owner · Cron and Workflow | Last successful scan, oldest pending job, last checkpoint age for running jobs, failed verification and cleanup lag. Alert when an eligible job has no progress beyond its step deadline plus scheduler interval, or on a ready-manifest mismatch. | Hide suspect output, inspect the job, instance and manifest digest, and resume the existing job from its verified chunk. |
| Assistant owner · quota and provider | Disabled-mode probe, admission grants/denials, unknown outcomes, quota DO errors and provider latency/failures. Alert on admission while disabled, an accounting invariant failure or sustained dependency failure while enabled. | Disable new admissions for the affected profile. Preserve consumed admissions and inspect redacted request state. Core tracking remains available. |

## Data in operational records

Every RPC and async attempt carries an opaque correlation ID. A delivery, job or upload also carries its stable operation ID and attempt number. Use these in restricted diagnostic records. Use bounded dimensions for metrics, such as service, route family, result class and bucket purpose. Never use raw IDs or customer-supplied strings as metric labels.

| Record | Contents, access and retention |
| --- | --- |
| Essential service health | Counts, latency, backlog, age, last progress and sanitized failures. Available to assigned operators even when app telemetry is off. |
| Security and change audit | Opaque actor, org, resource, decision, policy revision, action, time and outcome. Admin review is scoped. Replay, revocation, credential changes, alias moves and recovery reopening are auditable. Protect recovery evidence independently of the D1 point being restored. |
| Optional app telemetry | Default off. Enablement is an audited setting. Apply the same content exclusions to SDK, SSR, Worker logs, DOs, Queues, Workflow checkpoints and exported diagnostics. |
| Sensitive content | Exclude bearer tokens, secret material, signed URLs, receiver bodies, artifact contents, search terms, prompts, replies and unrestricted metadata. Strip URL paths/query strings and raw exception or provider bodies before recording errors. |

At pilot admission, the service owner records retention and access for diagnostics, audit, deduplication receipts, job outputs, quarantined work and recovery evidence. A receipt must outlive every supported retry or replay that relies on it. Retain immutable bytes, secret versions and recovery evidence through the declared restore window, subject to the approved data-retention policy. Record how deletion and restoration honor that policy.

## Release and recovery gates

- **Prototype.** Compare each selected route against the pinned upstream operation. Exercise audience mismatch, expired grants, CI revocation, role-scoped paging and a timeout after a write. Capture the expected RPC or SDK result and which stores changed.
- **MVP.** Run C-01 through C-08, C-11 logical export recovery and the disabled branch of C-09. When Assistant is enabled, also exercise quota, UTC rollover, provider timeout and live tool authorization. Verify the correlation chain from ingress through private work without sensitive content. Trigger each operational alert in a controlled fixture and confirm its owner receives it.
- **Production.** Before the rehearsal, approve target throughput, payload sizes, latency percentiles, error budgets, queue/Workflow age thresholds, RPO (maximum data loss) and RTO (time to restore each capability). Record the workload, measurement window, alert routing and authority to reopen. Show observed versus approved numbers for D1 metadata, referenced R2 objects, vault material, export jobs and enabled quota state. A missed target keeps that capability's gate open.
- **Mixed-version rollout.** Install consumers that accept the current and next schema before switching producers. Retain previous entrypoints, compatible storage and credential versions for in-flight work. On rollback, stop new work using the new schema, drain or quarantine outstanding jobs and verify both inventories before retiring a reader.
- **Restore rehearsal.** Exercise independently recoverable components and pause outbound and destructive work. Record an expected and observed result at every [reopening gate](recovery.md#restore-and-reopen--c-10), including the decision for uncertain webhook POSTs. A logical export alone cannot qualify restoration.

## Fault scenarios for the acceptance record

| Case | Required observation |
| --- | --- |
| C-03/C-04 · Move alias and overwrite a logical file during an expired-URL multi-file load | Listing, retries and every file in the first load resolve to its original version snapshot. A second load sees the new alias target. A revoked caller cannot renew. |
| C-04 · Complete in R2, lose D1 publication, then receive SDK abort | The matching physical generation survives. F06 publishes it once when proven. An active pin blocks competing purge. |
| C-07 · Two subscribers, duplicate message and a late relay mark | Both subscribers have distinct delivery IDs. Each has one durable terminal result. A late relay or DLQ write preserves success. A receiver may observe a duplicate POST. |
| C-07/C-08 · Signed and unsigned tests, rotated secret, disabled endpoint | The configured mode controls signatures for test and real delivery. An unreadable required secret withholds the send. Revocation suppresses stale work. Test response content stays out of records. |
| C-06/C-08/C-11 · Manifest written, ready write lost, access revoked | Authorized recovery verifies existing chunks and manifest once. Partial output is inaccessible and current scope gates download. |
| C-09 · Timeout across UTC midnight | Same actor/request returns its original admission status. There is one charge and at most one initial provider dispatch. Disabled mode requires no provider credential. |
| C-10 · D1 restored behind R2, Queue, vault or Workflow | Preserve newer evidence, quarantine uncertain work, reapply revocations, and reopen each capability only when its evidence gate passes. |

Record candidate revision, MLflow version, environment, fault point, expected and observed state, measured objective, owner and unresolved exceptions. These are future hosted checks.

<!-- OBS-v1 -->
## Worker observability acceptance

For each applicable task, add the matching role check after working behavior and before refinement. Include independent evidence of success, fault, recovery, signal safety and cleanup. A failed observation holds the affected path. See [Tenjin OBS-v1](../observability.md#task-observe).
