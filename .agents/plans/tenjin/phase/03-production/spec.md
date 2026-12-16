# Production specification

M04 supplies the hosted pilot evidence, workload mix, fault receipts, alert owners and open exceptions. To release a named Production candidate, rerun C-01 through C-08, C-11 and C-09 disabled. Add C-09 enabled when deploying Assistant. C-10 qualifies that candidate under load, after independently restoring its stores, and through a mixed-version rollback. [MVP handoff](../02-mvp/plan.md) · [Production plan](plan.md) · [Technical specification](../../SPEC.md)

## Worker release criteria

| Worker | Observable result required for release |
| --- | --- |
| SSR UI | Authenticated Registry and Experiments journeys meet approved latency and error targets. After Core restore, HTML, hydration, counts and suggestions respect current permissions. After rollback, existing pages load their original assets and reject invalid browser mutations. Only fingerprinted assets enter shared caches. Both views remain usable during an Export or Assistant outage. [UI rehearsal](plan.md#ssr-ui) |
| MLflow Gateway | Stock MLflow 3.18.0 passes discovery, field, error and pagination checks at the approved request mix across outgoing and incoming entrypoints. Fenced writes and unsupported proxy transfers return compatible failures. Revoked CI credentials remain denied after restore. Losing a create response after commit causes no second automatic allocation. [Gateway rehearsal](plan.md#mlflow-gateway) |
| Metadata Core | Concurrent ingestion, Registry writes, scoped FTS reads, export paging and relay meet approved commit, headroom and backlog targets. Before reopening restored D1, verify revocations, version allocation, source pins, FTS and atomic delivery creation for each intended subscriber. Stale claims fail and late dispatch updates preserve terminal outcomes. Record observed loss, reopening time and authorizer. [Core rehearsal](plan.md#metadata-core) |
| Artifact Transfer | Both buckets meet signing, transfer and reconciliation targets. A multi-file version retains its digests through alias movement, URL renewal and storage-class transition. Revoked renewal fails. Following R2 completion, a lost D1 write and SDK abort still yield one verified publication. Reopen purge last, after verifying exact generations and live references. [Artifact rehearsal](plan.md#artifact-transfer) |
| Webhook Delivery | Backlog drains within the approved window. Signed and unsigned subscriptions and synchronous tests preserve the pinned wire behavior. An unreadable configured key withholds the send. Each subscriber retains its delivery ID across automatic retries, and late relay or DLQ updates preserve success. Hold uncertain POSTs for audited disposition. An authorized replay gets a new generation. [Webhook rehearsal](plan.md#webhook-delivery) |
| Export | Concurrent generation and downloads meet approved targets alongside interactive Core traffic. Restore and rollback recover the original job from its verified chunks and manifest after a lost ready write. Partial or mismatched output stays hidden and revoked download rights are enforced. C-11 verifies authorized logical retrieval. C-10 verifies recovery across D1, R2 and Workflow state. [Export rehearsal](plan.md#export) |
| Optional Assistant | Every candidate passes the disabled probe. An enabled deployment must also pass the admission, recovery, rollback and provider checks below. [Assistant rehearsal](plan.md#optional-assistant) |

## C-10 restore and rollback criteria

Use the sanitized M02 expectations carried through M04. Before choosing the D1 recovery point, create the labeled lineage records, publish the synthetic HTML report, and reserve a separate upload with durable completion intent. Record the fixture labels and rehearsal IDs, distinct report and upload generations, original upload ID, and expected object digest. [M02 hosted comparisons](../02-mvp/tasks.md#m02-hosted-comparisons) · [Production rehearsals](plan.md#c-10-restore-and-rollback-rehearsals)

| Case and Workers | O02 independent-store restore | O03 mixed-version rollback |
| --- | --- | --- |
| Lineage · Metadata Core and MLflow Gateway | Before reopening metadata, Core must verify the run’s dataset input, the logged model’s source run and the Registry version’s model reference against the labeled records. After reopening, an authorized stock MLflow 3.18.0 client must read those same relationships through Gateway. A revoked CI credential must still be denied. | Read the same records through the supported outgoing and incoming Gateway/Core versions during rollout and after reversal. Each SDK readback must agree with Core’s durable relationships for the rehearsal IDs. |
| HTML report · Artifact Transfer and SSR UI | After signing and downloads reopen for the verified report generation, the authorized browser must download the report by default and Transfer must observe `Content-Disposition: attachment` on the actual response. A revoked caller must be denied a fresh URL. If inline preview is offered, verify an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. | Download from a page opened before rollback using its original fingerprinted assets, then from a newly rendered page after reversal. For both pages, verify the attachment header, the observed browser download and the same isolation for any offered preview. |
| Upload recovery · Artifact Transfer, Metadata Core and MLflow Gateway | Fence signing and purge. Restore D1 with completion intent and no catalog publication while R2 retains the completed generation. When recovery processing is authorized, deliver the SDK abort and let the hosted reconciliation Workflow recover the original attempt. Its generation and digest must match the expectation, with a terminal Core receipt and exactly one publication. Quarantine uncertain generations and reopen purge last after checking exact keys, live pins and reservations. | Switch versions between R2 completion and D1 publication. Deliver the SDK abort and repeat reconciliation. Match Gateway’s observations to the original upload ID, Transfer’s generation and digest, and Core’s terminal receipt. Repetition must preserve the completed bytes and exactly one catalog publication. |

## Assistant qualification by mode

| Candidate mode | Required evidence |
| --- | --- |
| Disabled | Probe the feature without a provider credential, including after rollback. The caller receives the disabled result and the provider receives zero calls. Record the deployment mode and mark provider load, quota contention, provider credential rotation and enabled-state recovery inapplicable. |
| Enabled | Retain the disabled result as well. Measure quota contention and provider latency near the cap. Deny admission when quota is unavailable, reauthorize each tool read and verify provider credential rotation. Retry a timed-out admission with the same actor and request ID across rollback and UTC midnight. Its original receipt must show one charge and at most one initial provider dispatch. Recheck current provider approval and tool permissions before reopening dispatch. Recover the original-window receipts or reopen in a fresh UTC window and reject admissions from the affected window. |

## Exit evidence

O01 compares observed capacity with objectives approved before testing. O02 records each capability's recovery point, data loss, authorized reopening time and approved recovery objectives. O03 exercises compatible readers and writers during rollback with work in flight. O05 qualifies lifecycle and credential rotation where applicable. O03 depends on O01 and O02. O04 decides release after O03 and O05. [C-10 task register](tasks.md)

Keep a redacted record for each Worker and applicable qualification dimension. Identify the M04 source case, named candidate, environment, workload or fault, expected and observed behavior, evidence location, owner and gate disposition. O04 requires separate O02 and O03 results for each participating Worker and rehearsal case. For O02, record the recovery point, measured loss, reopening authorizer and elapsed recovery time against approved RPO and RTO. For Gateway and UI, include when the dependency reopened and when the authorized journey succeeded. For O03, record the version pair, rollback trigger, in-flight IDs, client observations and durable outcomes during rollout and after reversal. [C-10 evidence record](tasks.md#c-10-evidence-record)

Exercise health, readiness and alert routing with optional app telemetry off. A failed invariant, missed target or missing applicable result keeps the gate open. Numeric targets await operator approval and hosted results await rehearsal. [Operating gates](../../worker-seams/operations.md#release-and-recovery-gates) · [Production feature cut](features.md)

## Rehearsal fixture retirement

Once O04 records the release decision and retains the evidence, revoke temporary rehearsal access and retire disposable identities, sessions and destinations. Core can retire lineage rows and rehearsal databases once readers, pins, outstanding work and recovery dependencies have cleared. Transfer can retire report objects, upload fixtures and isolated stores after checking exact generations, live references, active reservations and signed-URL expiry. Keep uncertain objects quarantined.

Retain old entrypoints and compatible schema readers until in-flight work is drained or quarantined, the reader inventory is clear and the rollback window has closed. Keep original fingerprinted UI assets while open pages or supported rollback readers can still request them. Preserve recovery points, redacted receipts, pinned generations and required key or vault versions through their applicable recovery windows. Record what was retired and the owner and reason for each retained fixture. [Release decision and retirement](plan.md#release-decision-and-retirement)

## Worker specifications

[SSR UI](workers/ui.md) · [MLflow Gateway](workers/gateway.md) · [Metadata Core](workers/core.md) · [Artifact Transfer](workers/artifact-transfer.md) · [Webhook Delivery](workers/webhook-delivery.md) · [Export](workers/export.md) · [Assistant](workers/assistant.md)

<!-- OBS-v1 -->
## Worker observability acceptance

For Production, verify service objectives, continuous monitoring, incident recovery, rollback and retention on the selected build. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
