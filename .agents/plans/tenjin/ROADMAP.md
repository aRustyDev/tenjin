# Roadmap and gate dependencies

```mermaid
flowchart LR
 P01[Pinned SDK oracle P01] --> P05[Scoped identity P05]
 P01 & P05 --> P02[Run tracking P02]
 P01 & P05 --> P07[Direct artifact transport P07]
 P07 --> P03[Multipart and reconciliation P03]
 P02 & P03 --> P06[Register and load pinned files P06]
 P06 --> P04[PoC evidence P04]
 P04 --> T01[Pinned routes T01]
 T01 --> T02[Core transactions and grants T02]
 T02 --> T03[SSR and search T03]
 T02 --> T04[Artifacts T04]
 T02 --> T05[Webhooks T05]
 T02 --> T06[Export fixtures T06]
 T02 -.-> T07[Optional provider stub T07]
 T03 & T04 & T05 & T06 --> T08[Prototype exit T08]
 T08 --> M01[Hosted identity M01]
 M01 --> M02[Registry tracking UI and transfer M02]
 M01 & T05 --> M05[Webhooks M05]
 M01 & T06 --> M06[Export M06]
 M01 --> M03[Disabled Assistant check on every candidate M03]
 T07 -.->|also required when enabled| M03
 M02 & M05 & M06 & M03 --> M07[Pilot admission M07]
 M07 --> M04[Post-pilot handoff M04]
 M04 --> O01[O01 Capacity]
 M04 --> O02[O02 Restore and reopen]
 M04 --> O05[O05 Lifecycle and credential rotation]
 O01 & O02 --> O03[O03 Mixed-version rollback]
 O03 & O05 --> O04[O04 Production release decision]
```

| Stage | Prerequisites | Exit evidence | Documents |
| --- | --- | --- | --- |
| PoC | Pinned SDK, scoped identity and isolated R2 and D1 fixtures | Scoped C-01, C-03 and C-04 proofs pass on a named candidate | [Plan](phase/00-poc/plan.md) · [Spec](phase/00-poc/spec.md) · [Tasks](phase/00-poc/tasks.md) |
| Prototype | PoC round trip and artifact transport | T08 joins scoped SSR/search, automated artifact recovery, isolated webhook delivery and the export fixture after pinned route comparisons | [Plan](phase/01-prototype/plan.md) · [Spec](phase/01-prototype/spec.md) · [Tasks](phase/01-prototype/tasks.md) |
| MVP | T08 and live Access/CI identities for M01 | C-01–C-08, C-11 and C-09 disabled on the hosted candidate, plus C-09 enabled when deployed | [Plan](phase/02-mvp/plan.md) · [Spec](phase/02-mvp/spec.md) · [Tasks](phase/02-mvp/tasks.md) |
| Production | M04 hosted pilot evidence and approved capacity and recovery objectives | O04 requires C-01 through C-08, C-11, C-09 disabled, C-09 enabled when deployed, and C-10 on the named Production candidate | [Plan](phase/03-production/plan.md) · [Spec](phase/03-production/spec.md) · [Tasks](phase/03-production/tasks.md) |

C-01 create experiment and run; C-02 log batch and retrieve history; C-03 register and load by version and alias; C-04 upload empty and large artifacts, interrupt and retry via the stock SDK, then reconcile the original attempt; C-05 search and update tags; C-06 validate store routing and external references; C-07 verify signed and unsigned webhooks, failure and replay; C-08 exercise role and token denials; C-09 verify disabled mode and, when enabled, enforce Assistant quota and authorization; C-10 qualify capacity, independent-store restore, mixed-version rollback, lifecycle and release readiness; C-11 generate and retrieve an authorized complete logical export, deny unauthorized access and reject partial output. Capture expected and actual results, matching candidate and environment for each case.

The target topology and phase-specific entrypoints are specified in the [Worker seam architecture](worker-seams/architecture.md). Capacity, recovery, binding restrictions and unchanged SDK compatibility remain evidence gates. Every release candidate exercises the disabled Assistant path. An enabled deployment also qualifies its provider and quota paths.

## Qualification evidence

Every stage records the candidate revision, MLflow version, case and task ID, actual Worker/store bindings, identity and fixture type, injected fault and its timing, expected caller response and durable state, observed response and state, and outstanding differences. Use opaque request, attempt and job IDs to correlate redacted evidence. Label each observation as fixture-backed, isolated integration, hosted pilot or Production rehearsal. Keep unchecked cases open. The named stage owner or reviewer records disposition before downstream release.

Follow each contract from its first PoC observation through the Prototype fixture, hosted pilot and Production rehearsal. The production release also re-runs applicable pilot cases. The source catalog defines interface semantics and the recovery ledger defines legal state changes. [Historical contract mapping](worker-seams/contracts.md#inventory-traceability) · [Recovery tables](worker-seams/recovery.md) · [Production fault scenarios](worker-seams/operations.md#fault-scenarios-for-the-acceptance-record)

| Contract and flow | PoC evidence | Prototype evidence | Hosted MVP evidence | Production use |
| --- | --- | --- | --- | --- |
| int-sdk, int-data · F00, F01, F02, F03 | P01/P05 pin wire contract and scope. P02/P06 record run and version writes. | T01/T02 compare route errors, ambiguous creates, concurrency, transactional effects and lineage relationships. T08 closes comparisons. | M01/M02 verify identities, SDK compatibility, scoped reads and the same dataset-to-version relationships. M05 covers SDK webhook methods. | O01 SDK capacity. O02 verifies restored lineage against Core. O03 compares the same records across Gateway/Core versions. |
| int-ui · F00, F01, F05, F07 | SDK reads only. Browser UI may use a fixture. | T03 proves SSR scope, cursor isolation and immediate tag updates. T03/T04 share a synthetic HTML report. | M01/M02 verify Access, CSRF, views, dependency degradation and default attachment handling in the hosted browser. | O01 search latency. O02 verifies the report download after reopening. O03 repeats it from an existing page and a newly rendered page. |
| int-artifact · F03, F04, F05, F06 | P03 records interruption and reconciliation. P06 proves pinned alias renewal. | T04 proves R2-complete/D1-failed recovery and pin/purge exclusion. | M02 repeats faults on hosted bindings and denies revoked renewal. | O02 verifies the original upload and report generations before reopening. O03 repeats upload reconciliation and checks report headers across rollback. O05 verifies lifecycle. |
| int-relay, int-delivery · F03, F07, F08 | P01 captures webhook fixtures. | T05 proves fan-out, both signing modes, duplicate messages and late dispatch. | M05 repeats delivery faults with the vault, DLQ, disabled receiver, rotation and audited replay. | O02 resolves uncertain sends, O03 qualifies relay rollback, O05 rotates keys |
| int-workflow · F06, F09 | P03 reconciles one original upload. Export is deferred. | T04 records catalog state and digest after completion, a lost catalog write and abort. T06 proves job, chunk and manifest recovery with fixtures. | M02 repeats T04 via the hosted reconciliation Workflow and compares the catalog outcome and digest. M06 verifies bounded export and revoked download (C-11). | O02 reconciles outstanding uploads and verifies export manifests after restore. O03 repeats reconciliation after the SDK abort and confirms one upload publication. |
| int-quota, int-provider · F10 | Provider and quota deferred. | Conditional T07 proves original-window admission with a stub. | M03 always checks disabled mode. If enabled, require T07 and qualify the provider, live tool grants and quota recovery. | O04 always requires the disabled probe. Enabled candidates also qualify quota load, trusted-window recovery, rollback and credential rotation. |

**C-10 handoff.** P03/P06 supply object generations and file digests. T02/T04/T05/T06 establish independently inspectable D1, R2, Queue, vault and Workflow state. M04 supplies hosted receipts, revocation evidence, operator routing and workload observations. Production restores D1 behind those stores in rehearsal, holds uncertain webhook sends, verifies scoped reads and manifests, and reopens purge last. Record approved recovery time, acceptable data loss and observed results per capability. [Restore and reopening sequence](worker-seams/recovery.md#restore-and-reopen--c-10)

## Production release criteria by Worker

Use the sanitized M02 cases and M04 workload on the named Production candidate. Before selecting the D1 recovery point, create the labeled lineage records, publish the HTML report and reserve a separate upload with durable completion intent. Record the rehearsal label-to-ID mapping, distinct report and upload generations, original upload ID and expected digest. [Production C-10 criteria](phase/03-production/spec.md#c-10-restore-and-rollback-criteria)

Owners approve capacity targets, allowable data loss and time to reopen before the rehearsal. Keep separate O02 restore and O03 rollback results for each participating Worker and case. O02 records the recovery point, measured loss, reopening authorizer and elapsed recovery time against approved objectives, including when the authorized SDK or browser journey resumes. O03 records the version pair, rollback trigger, in-flight IDs and observed client and durable outcomes during rollout and after reversal. O04 reviews the results of O01–O03 and O05, checks alert delivery with optional app telemetry off, and records the evidence location, owner and decision. A failed invariant, missed target or missing applicable result keeps the gate open. [Production specification](phase/03-production/spec.md#worker-release-criteria) · [Task register](phase/03-production/tasks.md#c-10-evidence-record)

| Worker | Evidence required at O04 |
| --- | --- |
| SSR UI | Authenticated Registry and Experiments journeys meet latency and error targets. Restored permissions scope HTML, hydration and search results. Both views remain usable during an Export or Assistant outage. After O02 reopens downloads for the verified HTML report, pair the browser’s default download with Transfer’s attachment header. For O03, repeat from a pre-rollback page using its original fingerprinted assets and from a newly rendered page. In both rehearsals, any inline preview must use an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. |
| MLflow Gateway | Stock MLflow 3.18.0 preserves discovery, fields, errors and pagination across versions. After Core reopens in O02, an authorized SDK client must read the three restored lineage relationships verified by Core. A revoked CI credential stays denied. During O03 rollout and after reversal, compare the same reads with Core across the outgoing and incoming versions. Correlate SDK completion and abort observations with the original upload ID. A lost create response causes no second automatic allocation. |
| Metadata Core | Mixed D1 traffic meets commit, headroom and backlog targets. Before reopening, verify revocations, version allocation, source pins, FTS and one atomic delivery record per subscriber. For O02, check the run’s dataset input, the logged model’s source run and the Registry version’s model reference against the fixture labels before reopening. For O03, compare Gateway’s reads with those durable relationships during rollout and after reversal. In both rehearsals, Core’s terminal upload receipt must identify one catalog publication for the verified generation. Stale claims fail and late dispatch updates preserve terminal outcomes. |
| Artifact Transfer | Both buckets meet signing, transfer and reconciliation targets. File digests survive alias movement, URL renewal and storage-class transition. For O02, fence signing and purge, then restore D1 with completion intent and no catalog publication while R2 retains the completed generation. Once authorized, deliver the SDK abort and let the hosted Workflow reconcile the original attempt. For O03, reverse versions between completion and publication, deliver the abort and repeat reconciliation. In both cases the original generation must retain its expected digest and Core’s terminal receipt must show one publication. For each F-03 report download, verify the actual `Content-Disposition: attachment` response. Deny fresh URLs after revocation, quarantine uncertain generations and reopen purge last after checking exact keys, live pins and reservations. |
| Webhook Delivery | Backlog drains within the approved window. Signed and unsigned delivery and synchronous tests preserve wire behavior. Automatic retries reuse each subscriber's delivery ID, late updates preserve success, and an unreadable signing key withholds the send. Hold uncertain sends for audited disposition. Authorized replay gets a new generation. |
| Export | Concurrent generation and downloads meet targets alongside interactive Core traffic. C-11 verifies authorized logical retrieval. C-10 requires the same job to recover from its verified chunks and manifest after independent-store restore and rollback. Partial output stays hidden and revoked downloads are denied. |
| Optional Assistant | Record the disabled C-09 result for every candidate. Enabled deployments must supply both C-09 results and the additional C-10 evidence below. |

**Disabled on every candidate.** Probe without provider credentials, including after rollback. The caller must receive the disabled result with zero provider dispatches. On a disabled deployment, record provider load, quota contention, provider credential rotation and enabled-state recovery as inapplicable.

**Additionally when enabled.** Measure org quota contention and provider latency near the cap. Deny admission during quota failure, authorize every tool read and verify provider credential rotation. Repeat a timed-out admission for the same actor and request ID across rollback and UTC midnight. Its original receipt must show one charge and at most one initial dispatch. Before reopening, verify provider approval and live permissions. Recover the original-window receipts or start a fresh UTC window and reject admissions from the affected window. [Assistant qualification by mode](phase/03-production/spec.md#assistant-qualification-by-mode)

## Evidence for later seam decisions

During prototype and pilot work, record observed ingestion and search latency, D1 growth, oldest unpublished outbox age, delivery failure and retry rates, transfer volume by bucket, export traffic, and ownership or credential restrictions when available. Production qualification includes representative capacity and recovery measurements. Compare observations against the [further seam criteria](PLAN.md#further-seam-decisions) if a boundary creates an actual constraint. Thresholds and team ownership are not yet established. An extra split is not a phase prerequisite.

Use the [operating and fault scenarios](worker-seams/operations.md) to record expected and observed results. The C-10 restore record includes separate approvals for metadata, artifact reads, egress and purge.

## Work dependencies

```mermaid
flowchart LR
 ORACLE[SDK oracle and scoped identity] --> TRACK[Tracking slice]
 ORACLE --> ART[Managed transfer slice]
 TRACK --> REG[Managed registration and model load]
 ART --> REG
 TRACK --> DATA[Metadata and transactional FTS]
 REG --> DATA
 DATA --> UI[Authorized search and SSR]
 REG & DATA --> HOOK[Registry outbox and webhook delivery]
 DATA --> EXPORT[Scoped export and manifest]
 DATA --> ACCESS[Hosted Access and CI]
 ACCESS --> OFF[Disabled Assistant check]
 DATA -.-> ON[Read-only tools and quota with approved provider]
 ACCESS -.-> ON
 UI & REG & ART & ACCESS --> JOURNEYS[Hosted product journeys M02]
 ACCESS & HOOK --> DELIVERY[Hosted webhooks M05]
 ACCESS & EXPORT --> RETRIEVAL[Hosted export M06]
 JOURNEYS & DELIVERY & RETRIEVAL & OFF --> PILOT[Pilot admission M07]
 ON -.->|also required when enabled| PILOT
 PILOT --> HANDOFF[Observed pilot workload and receipts M04]
 HANDOFF --> PROD[Production Worker release gates]
```

The task registers identify the stage-specific prerequisites and evidence. UI fixtures can progress in parallel with data work. Webhook and export branches are independent. MVP and Production both qualify disabled Assistant behavior. Enabled deployments qualify both modes. C-11 covers logical export and is separate from C-10 point-in-time recovery.

## Development handoffs and temporary work

The stage gates remain in the table above. The work below makes the handoff and retirement of temporary dependencies explicit. Assign the named stage owner or reviewer before executing each handoff and record the environment, ownership, retained evidence and outstanding exceptions.

| Handoff | Temporary resources or controls | Evidence and retirement condition |
| --- | --- | --- |
| PoC exit · P04 | Isolated D1 and R2 resources, scoped test credentials, a small model, large synthetic files and any local UI fixture. | Record the named candidate and scoped C-01/C-03/C-04 outcomes, receipt and object evidence, fixture provenance and reproduction recipe. Retain sanitized SDK fixtures and expected results for T01/T04. Reconcile or explicitly retain uncertain uploads, revoke test credentials and retire hosted test resources after the evidence and cleanup decision are recorded. |
| Prototype integration · T08 | Isolated hosted bindings, synthetic identities and records, test Queue and receivers, Workflow fixtures and a provider stub when Assistant work starts. | Retain selected-route comparisons, injected-failure timing and durable state, T03–T06 results and conditional T07 evidence. Pass sanitized lineage expectations, the HTML report recipe and the completion/abort catalog outcome and digest to M02. Verify timeout-after-commit recovery. Hand results and remaining failures to M01. Confirm that test identities, receivers and provider stubs cannot be used in the pilot, then retire isolated resources after dependent evidence is preserved. |
| MVP admission · M07 | Staging rehearsal with pilot-shaped bindings, scoped test principals, controlled receivers and temporary alert probes. | Record C-01–C-08, C-11 and applicable C-09, operation owners, alert routing and retained recovery fixtures before pilot admission. Verify pilot bindings exclude staging identities, destinations, fault controls and any test-only reconciliation trigger. Confirm disabled Assistant mode without credentials. Keep sanitized recipes, expected relationships and protected recovery evidence, then retire staged report objects and lineage records. |
| Post-pilot handoff · M04 | Remaining pilot fixtures, controlled fault data and protected recovery material. | Give O01 the observed workload mix, O02 the redacted fault receipts and restore/rollback fixtures, and O05 the generation and credential-version references needed for lifecycle and rotation checks. Record open exceptions and the retention or retirement decision for each remaining fixture before cleanup. [M04 acceptance](phase/02-mvp/tasks.md#task-m04) |
| Production rehearsal and rollout · O01–O05 | Isolated restore targets and synthetic fault fixtures. During a contract change, retain old and new consumers, compatible schemas and key versions while work drains and rollback remains viable. | After O04 records the decision and retains separate O02 and O03 results, revoke rehearsal access. Core can retire lineage rows and stores when readers, pins, pending work and recovery dependencies clear. Transfer can retire report objects and upload fixtures after verifying exact generations, live references, reservations and signed-URL expiry. Keep uncertain generations quarantined. [Production fixture retirement](phase/03-production/spec.md#rehearsal-fixture-retirement) |

During Production cleanup, keep old entrypoints and compatible schema readers until outstanding work is drained or quarantined, their reader inventory is clear and the rollback window has closed. Keep original UI assets while open pages or supported rollback readers need them. Retain recovery points, redacted receipts, pinned generations and the key or vault versions needed for replay or recovery through the approved windows. Record each retired fixture and the owner and reason for anything retained.

These are future design and acceptance activities. Logical export C-11 is distinct from point-in-time restoration C-10. [Recovery tables](worker-seams/recovery.md) · [Operating gates](worker-seams/operations.md)

The [detailed implementation roadmap](implementation-roadmap/index.md) links each Worker phase spec to task IDs, dependencies, evidence and temporary-work retirement. M07 precedes pilot admission and M04 records post-pilot evidence.

<!-- OBS-v1 -->
## Worker observability acceptance

Each active role inherits the stage-specific signal contract and operation proof. Embedded work uses the serving host. Preserve explicitly disabled roles and document their activation gate. See [Tenjin OBS-v1](observability.md#task-observe).
