# Production plan

C-10 qualifies the release candidate under representative load, loss of state, and a version rollback. M04 is the entry gate. Carry forward the hosted pilot's candidate revision, C-01 through C-08, C-11, C-09 disabled and, when deployed, C-09 enabled. Include the workload mix, redacted fault receipts, alert owners and recipients, unresolved differences, and the inventory of retired pilot credentials and fixtures. Identify the Production candidate, bindings, schema versions and approved rehearsal destinations separately. [MVP handoff](../02-mvp/plan.md) · [MVP task register](../02-mvp/tasks.md)

Before the rehearsal, each service owner records the workload, measurement window, throughput, latency and error targets that apply to their Worker. For background work, include oldest eligible work and time to drain after a dependency recovers. The recovery owner approves maximum data loss (RPO), time to reopen (RTO), and the authority to reopen each capability. A stateless ingress inherits the loss window of its authoritative dependency and has its own measured time to resume service. [Operating gates](../../worker-seams/operations.md#release-and-recovery-gates)

## C-10 restore and rollback rehearsals

Recreate the M02 cases in the isolated rehearsal environment using the sanitized recipes and expected results carried through M04. Before choosing the D1 recovery point, use the stock SDK to create the labeled lineage records, publish the synthetic HTML report, and reserve a separate upload with its completion intent. Record the label-to-ID mapping, distinct report and upload generations, original upload ID and expected object digest. Choose a point before the upload's catalog publication. For O03, reproduce that outstanding upload on the version pair under test. [M02 hosted comparisons](../02-mvp/tasks.md#m02-hosted-comparisons) · [M04 evidence handoff](../02-mvp/tasks.md#task-m04)

| Case and Workers | O02 independent-store restore | O03 mixed-version rollback |
| --- | --- | --- |
| Lineage · Metadata Core and MLflow Gateway | Before reopening metadata, Core checks the restored run’s dataset input, the logged model’s source run and the Registry version’s model reference against the rehearsal labels. After reopening, an authorized stock MLflow 3.18.0 client must read the same three relationships through Gateway. A revoked CI credential must still fail. | Read the same records through supported outgoing and incoming Gateway/Core combinations during rollout and after reversal. Compare each SDK readback with the labeled durable records. |
| HTML report · Artifact Transfer and SSR UI | Once signing and downloads reopen for the verified report generation, compare the actual `Content-Disposition: attachment` response with the authorized browser’s default download. Deny a revoked caller a fresh URL. If inline preview is offered, verify an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. | Keep an authenticated page open before reversal. Download the report from that page using its original fingerprinted assets and from a newly rendered page after rollback. For each, record the attachment header and browser result, and verify the same isolation for any offered preview. |
| Upload recovery · Artifact Transfer and Metadata Core, observed through MLflow Gateway | Fence signing and purge. Restore D1 with the completion intent and no publication while R2 retains the completed generation. Once recovery processing is authorized, deliver the SDK abort and let the hosted reconciliation Workflow process the original attempt. Compare the exact-generation digest, terminal catalog receipt and count of one verified publication with M02. Quarantine uncertain generations. Reopen purge last after checking exact keys, pins and active reservations. | Switch versions between R2 completion and D1 publication. Deliver the SDK abort and repeat reconciliation. Correlate Gateway’s completion and abort observations with the original upload ID, Transfer’s generation and digest, and Core’s terminal receipt. Repeated processing must preserve that generation, its digest and exactly one catalog publication. |

Each participating Worker supplies its own redacted observation for O02 and O03. Use the rehearsal label, report generation or upload ID to match observations across Workers. [Gateway spec](workers/gateway.md#exit-evidence) · [Core spec](workers/core.md#exit-evidence) · [UI spec](workers/ui.md#exit-evidence) · [Transfer spec](workers/artifact-transfer.md#exit-evidence)

## Worker qualification

Each Worker contributes capacity evidence to O01, recovery evidence to O02, and mixed-version evidence to O03. O05 covers storage lifecycle and credential rotation. O04 uses the release checks below to decide whether the candidate can serve the intended scope.

### SSR UI

Carry forward M01 role, session and CSRF cases and M02 Registry, Experiments, SSR search and dependency-outage results. [UI spec](../../workers/ui.md)

- **Capacity.** Replay authenticated browse, compare, search and pagination at the pilot query mix. Measure end-to-end render latency, error rate and Core read latency.
- **Restore.** Revalidate sessions and live permissions against recovered Core. For two differently scoped users, inspect HTML, hydration data, counts and suggestions. Try an expired session and another user's cursor.
- **Rollback.** Exercise old and new UI/Core combinations and load a page rendered before rollback using its original asset URLs. Verify hydration, cache isolation and CSRF rejection.
- **Release.** Both authenticated journeys meet their targets. An Export or Assistant outage leaves Registry and Experiments usable. Only fingerprinted assets are shared-cache eligible.

### MLflow Gateway

Carry forward M01 scoped CI denials, M02 pinned discovery, tracking, Registry and artifact fixtures, and M05 synchronous webhook test results. [Gateway spec](../../workers/gateway.md)

- **Capacity.** Drive stock MLflow 3.18.0 traffic at the pilot mix. Measure discovery success, per-family request rates, latency and errors. Separate signing/control latency from direct R2 byte transfer.
- **Restore.** During the fence, a write receives a compatible failure. After Core reopens, a revoked token still fails while an authorized SDK round trip succeeds. Compare the response and resulting metadata.
- **Rollback.** Run the pinned client against the outgoing and incoming private entrypoints during rollout and reversal. Lose a create response after Core commits. Inspect the allocation and Gateway attempts.
- **Release.** Discovery, fields, error envelopes and pagination match the selected routes. A lost response causes no second automatic allocation. Unsupported proxy transfer fails explicitly. [Route catalog](../../worker-seams/contracts.md#mlflow-3180-public-routes)

### Metadata Core

Carry forward M01 grants, revocations and audit decisions, M02 transaction and source-pin evidence, M05 per-subscriber delivery receipts, and M06 export job records. [Core spec](../../workers/core.md)

- **Capacity.** Run metric batches, concurrent version creation, scoped FTS reads, export paging and outbox relay together. Record commit latency, D1 growth and headroom, oldest unpublished age and drain time.
- **Restore.** Restore D1 to the selected point behind newer R2, Queue, vault and Workflow state. Invalidate old grants and claims, reapply revocations, and check version allocation, pinned sources, FTS visibility and atomic event fan-out. Compare retained audit and receipts for the recovery interval.
- **Rollback.** Run previous and candidate private callers against the compatible schema, including an outstanding relay lease. Verify stale fences fail and a late dispatch mark preserves a consumer's success.
- **Release.** Record the recovery point, observed loss and authorized reopening time for metadata reads and writes. A committed Registry mutation retains one delivery per intended subscriber.

### Artifact Transfer

Carry forward M02 bucket routes, multi-file snapshot digests, URL renewal and revocation results, upload receipts and reference-versus-purge cases. [Artifact Transfer spec](../../workers/artifact-transfer.md)

- **Capacity.** Measure signing latency, direct upload/download throughput per bucket, and reconciliation lag while serving concurrent multipart transfers. Include empty and large objects.
- **Restore.** Account for outstanding signed URLs through expiry. Reconcile the exact immutable keys against D1 pins and completion intent. Reopen signing and downloads only for verified generations. Retain uncertain objects. Reopen purge last, after a dry run verifies exact keys and live references.
- **Rollback.** Switch versions between multipart completion in R2 and publication in D1. Deliver the SDK abort and retry reconciliation. Renew a URL after an alias move and verify the entire pinned file set.
- **Release.** Digests match, verified completions publish once, revoked renewal fails, and lifecycle transition preserves retrievability and live pins. Exercise signing-key rotation under O05.

### Webhook Delivery

Carry forward M05 receiver observations for two subscribers, signed and unsigned modes, secret rotation, late updates, retries, DLQ and authorized replay. [Webhook Delivery spec](../../workers/webhook-delivery.md)

- **Capacity.** Exercise fan-out with a healthy receiver and a failing one. Measure oldest pending delivery, retry rate, DLQ age and drain time after recovery.
- **Restore.** Fence outbound sends and replay. Match each pending ID to the current approved subscription revision, signing mode and recoverable vault version. Hold uncertain external POSTs for audited disposition. An unreadable required key withholds the send.
- **Rollback.** Install compatible readers before changing producers. Deliver a duplicate while rolling back with pending Queue and DLQ work. Check that a late dispatch or DLQ update preserves success. Drain or quarantine incompatible messages.
- **Release.** Each subscriber keeps its delivery ID across automatic retries and its terminal receipt. A receiver can see repeated POSTs after an uncertain send. Audited replay gets a new generation. Both signing modes and the synchronous test produce the pinned wire behavior.

### Export

Carry forward M06/C-11 job and Workflow IDs, bounded cursors, chunk digests, manifest, lost-ready-write recovery and revoked-download observations. [Export spec](../../workers/export.md)

- **Capacity.** Run concurrent generation and downloads alongside interactive Core traffic. Measure paging throughput, job age, download throughput and the effect on interactive latency.
- **Restore.** Compare D1 jobs, R2 chunks and manifests with running Workflow instances. Reverify a manifest whose ready write was lost. Quarantine stale work and recheck current authority over the entire manifest before reopening its download.
- **Rollback.** Resume an in-flight job under a compatible reader using its original bounds, cursor, chunk keys and manifest version. Repeat its schedule occurrence and inspect job count and output.
- **Release.** The same job produces one verified result. Partial or mismatched output stays hidden, and a revoked principal cannot retrieve a completed export. C-11 proves logical retrieval. C-10 separately proves recovery from independently restored stores.

### Optional Assistant

Carry forward the M03/C-09 disabled result for every candidate. An enabled candidate also needs the approved connection, tool-denial cases, quota receipts and provider-timeout evidence from M03. [Assistant spec](../../workers/assistant.md)

- **Capacity.** Probe the disabled entrypoint with no provider credential. When enabled, exercise concurrent org/day admissions near the cap, measuring admission latency, provider latency, denials and unknown outcomes.
- **Restore.** Keep dispatch fenced until provider approval, current tool permissions and original-window receipts are trusted. If receipts cannot be recovered, reopen in a fresh UTC window and reject admissions from the affected window.
- **Rollback.** Repeat an admitted timeout with the same actor and request ID across a version change and UTC midnight. Check the original receipt, charge and initial provider dispatch count. Rolling back to disabled mode stops new dispatches.
- **Release.** Disabled mode makes zero provider calls and requires no quota or provider load rehearsal. Enabled mode denies admission when quota is unavailable, rechecks each tool read, and produces one charge and at most one initial dispatch per admission.

## Release decision and retirement

O04 follows O03 and O05. Rerun applicable pilot cases on the named release candidate and review separate O02 and O03 results for each participating Worker and rehearsal case. With optional application telemetry off, exercise the applicable alerts, confirm receipt by the on-call owner and trace a fault to a redacted durable receipt. Record pass, failure, or disabled-feature applicability per check, the evidence location and the decision owner. Missing evidence, a failed invariant or a missed objective keeps the affected gate open. [Production tasks](tasks.md) · [Restore and reopening sequence](../../worker-seams/recovery.md#restore-and-reopen--c-10)

After O04 records the release decision and retains the evidence, revoke temporary rehearsal access and retire disposable identities, sessions and destinations. Core can retire rehearsal lineage rows and databases once their readers, pins, outstanding work and recovery dependencies are accounted for. Transfer can retire report objects, upload fixtures and their isolated stores only after checking exact generations, live references, active reservations and signed-URL expiry. Keep uncertain objects quarantined.

Keep old entrypoints and compatible schema readers until in-flight work is drained or quarantined, the reader inventory is clear and the rollback window has closed. Keep original fingerprinted assets while open pages or supported rollback readers can request them. Preserve recovery points, redacted receipts, pinned generations and required key or vault versions through their applicable recovery windows. Record each fixture’s disposition and give an owner and reason for anything retained. Further Worker splits require a separate decision based on observed constraints. [Handoff register](../../ROADMAP.md#development-handoffs-and-temporary-work) · [Seam decision criteria](../../PLAN.md#further-seam-decisions)

[Stage specification](spec.md) · [Feature cut](features.md) · [Roadmap](../../ROADMAP.md)
