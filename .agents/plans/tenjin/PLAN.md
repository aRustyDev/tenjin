# Implementation plan

This plan is a future implementation handoff. Establish MLflow 3.18.0 as the oracle and use fixtures with explicit versions and provenance. Record each candidate commit, configuration, environment, case, result and limitations. Maintain an endpoint matrix and compare request/response behavior to upstream for every advertised operation.

The PoC proves SDK transport and model resolution before expanding the surface. Prototype establishes D1 and R2 data ownership, SSR search and service boundaries. MVP qualifies a single-organization pilot. Production depends on measured throughput, backups, restore, incident procedures and signed release evidence. See [phase roadmap](ROADMAP.md).

No existing issue tracker or execution evidence has been found in this repository. Link issues when they exist and retain local IDs in the meantime. Each stage records dependencies, failure conditions and temporary resources to retire. An unverified result remains open.

## Proposed Worker boundaries

Use the [Worker seam architecture](worker-seams/architecture.md) as the target. Public SSR UI and MLflow Gateway call private Metadata Core and scoped Artifact Transfer, Webhook Delivery, Export and optional Assistant Workers. Metadata Core alone owns D1 mutations, FTS and the outbox. R2, Queue, Workflows and DOs are attached to the Workers that need them.

Prove compatibility and transfer behavior in the PoC. In prototype, establish named service contracts, Core transactions and artifact recovery. Qualify private boundaries, delivery, export and operational controls for the pilot. Production requires capacity and recovery evidence. Version contracts before moving callers, retain compatible consumers during transition and drain outstanding operations before retiring an earlier grouping. [Security and acceptance gates](worker-seams/security.md)

## Further seam decisions

The seven-Worker proposal remains the provisional target, including the optional Assistant. The [further seam assessment](worker-seams/further-seams.md) records alternatives and their flow and data consequences. These are decision criteria for revisiting the design, not additional pilot services.

| Candidate | Evidence to revisit | Conditions to preserve |
| --- | --- | --- |
| Outbox Relay | Sustained measured backlog, relay failures or release cadence interfere with Core. This is the first extraction candidate. | Core owns the D1 mutation, outbox, lease and dispatch status. The relay uses a scoped Core entrypoint and stable delivery IDs. |
| Model Transfer and Experiment Artifact Transfer | Different bucket custodians or credential policies, or measured transfer load needs isolation. | Enforce actual bucket and credential isolation. Core retains generation, reference and purge authority. |
| Tracking and Registry | D1 write throughput, data volume or independent ownership warrants another authority. | Qualify durable source pins, deletion exclusion, ambiguous commits, recovery, cross-store search and unchanged SDK behavior. |
| Search Projection | Measured search load needs independent indexing. | Reauthorize candidate IDs in Core, expose freshness, prevent stale revisions overwriting newer data and retain primary search for required freshness. |
| Webhook Admin and Secret Vault | Separate administrative ownership or deployment privileges are needed. | Specify secret-version staging, rotation, reference commit, recovery and cleanup. |
| Artifact Reconciler | Independent operations ownership or enforceable credential separation is needed. | Use Core claims and exact generations, exclude active uploads and referenced objects, and reconcile uncertain completion. |
| Identity Policy | Multiple issuers, credential ownership or policy changes justify separate operation. | Define revocation, claim expiry and authorization-to-write behavior. |
| Export Download | Measured download traffic or a distinct read-only custodian justifies the boundary. | Reauthorize downloads and expose only a verified completed manifest and objects. |

Record the workload or ownership evidence, the proposed contract and principal, affected stores and writer, consistency and revocation behavior, operational cost, rollback and recovery for any candidate selected later. Exercise timeout after commit, duplicate or reordered work, dependency failure, authorization and mixed-version release as relevant. The existing phase gates do not require any additional split. [Candidate flows and data ledger](worker-seams/further-seams.md)

Use the [interface catalog](worker-seams/contracts.md) for caller and owner contracts, [recovery tables](worker-seams/recovery.md) for ambiguous outcomes, and [operating requirements](worker-seams/operations.md) for pilot and production evidence.

## Feature sequence and dependency graph

The feature matrix traces each track from PoC through Prototype and MVP to its Production target. [Feature tracks and phase cuts](FEATURES.md)

Pin the SDK oracle and establish scoped test access, then develop the minimum Tracking and managed transfer slices in parallel. Join them at registration and version/alias load. A live Registry reference requires a verified artifact generation and blocks purge.

Source metadata, transactional FTS and tags, and authorized lookups unblock search and run comparison. SSR may start against fixtures. Webhooks depend on Registry events, transactional outbox, approved receivers and secret handling. Export depends on scoped Core reads, job state and a private bucket. These branches can proceed independently. The optional Assistant depends on authorized read projections and quota admission. Its enabled branch may follow the pilot.

PoC proves the scoped C-01, C-03 and C-04 cases. T08 joins the required Prototype branches. M04 records the hosted pilot results, workload, redacted fault receipts, alert owners and open exceptions for the Production team. [Evidence and phase gates](ROADMAP.md)

## Forward execution and handoff

Carry the P04, T08 and M04 evidence into each subsequent stage before retiring fixtures. Keep compatible readers, receipts, object generations and key versions through the approved rollback and recovery windows. [Development handoffs and retirement records](ROADMAP.md#development-handoffs-and-temporary-work)

| Production task | Depends on | Evidence produced |
| --- | --- | --- |
| O01 · Capacity | M04 | Observed throughput, latency, error rates and backlog drain against targets approved for the pilot workload mix. |
| O02 · Restore | M04 | Recovery point, measured loss, reopening authorizer and elapsed time against approved objectives for each capability after D1 is restored behind its dependent stores. For Gateway and UI, include dependency reopening and recovery of the authorized end-to-end journey. |
| O05 · Lifecycle and rotation | M04 | Pinned model retrieval after tier transition, credential rotation results and access to retained recovery material. |
| O03 · Rollback | O01, O02 | Version pair, rollback trigger and in-flight IDs. Compare client observations and durable outcomes during rollout and after reversal. Record the final disposition of each in-flight operation. |
| O04 · Release decision | O03, O05 | Rerun C-01 through C-08, C-11, C-09 disabled and, for enabled deployments, C-09 enabled. Decide C-10 on the named Production candidate using all applicable Worker results, including separate O02 and O03 evidence for each participating Worker and rehearsal case. |

### C-10 rehearsal sequence

Use the sanitized M02 recipes and expected results handed off at M04. Before selecting the D1 recovery point, use the stock SDK to create the labeled lineage records, publish the synthetic HTML report, and reserve a separate upload with durable completion intent. Record the mapping from labels to rehearsal IDs, the distinct report and upload generations, the original upload ID and the expected digest. For O03, start a fresh rehearsal attempt on the outgoing version and keep that upload in flight across the version change. [M02 hosted comparisons](phase/02-mvp/tasks.md#m02-hosted-comparisons) · [Production rehearsal plan](phase/03-production/plan.md#c-10-restore-and-rollback-rehearsals)

| Case | O02 independent-store restore | O03 mixed-version rollback |
| --- | --- | --- |
| Lineage | Before reopening metadata, Core verifies the run’s dataset input, the logged model’s source run and the Registry version’s model reference. After reopening, compare an authorized stock MLflow 3.18.0 read through Gateway with those labeled records. Confirm a revoked CI credential still fails. | Read the same records through supported outgoing and incoming Gateway/Core versions during rollout and after reversal. Compare each SDK result with Core’s durable relationships. |
| HTML report | After signing and downloads reopen for the verified generation, compare Transfer’s actual `Content-Disposition: attachment` header with the authorized browser download. Deny a fresh URL after revocation. For any offered preview, verify an isolated origin without Tenjin cookies or a sandbox excluding scripts and same-origin privileges. | Keep an authenticated page open across reversal. Download the report from that page with its original fingerprinted assets, then from a newly rendered page. For each page record the header, browser outcome and isolation of any offered preview. |
| Upload recovery | Fence signing and purge. Restore D1 with completion intent and no catalog publication while R2 retains the completed generation. Once recovery processing is authorized, deliver the SDK abort and let the hosted reconciliation Workflow recover the original attempt. Verify the generation, expected digest and terminal receipt for exactly one publication. Quarantine uncertain generations and reopen purge last after checking exact keys, live pins and active reservations. | Reverse versions between R2 completion and D1 publication. Deliver the SDK abort and repeat reconciliation. Match Gateway’s observations to the original upload ID, Transfer’s generation and digest, and Core’s terminal receipt. The completed bytes and single publication must survive the retry. |

### Worker evidence for C-10

| Worker | Evidence to bring to O04 |
| --- | --- |
| [SSR UI](SPEC.md#ssr-ui) | Journey latency and errors, scoped page and hydration results after restore, and asset loading and CSRF checks across rollback. Include an optional-panel outage. |
| [MLflow Gateway](SPEC.md#mlflow-gateway) | Pinned SDK comparisons across revisions, a revoked CI denial, and the allocation count after a lost create response. |
| [Metadata Core](SPEC.md#metadata-core) | Mixed-load D1 and relay measurements, recovered permissions and pins, per-subscriber outbox records, and a stale lease rejected after recovery. |
| [Artifact Transfer](SPEC.md#artifact-transfer) | Per-bucket transfer measurements, original file digests after alias movement and URL renewal, completion and abort receipts, and live-pin checks before purge. |
| [Webhook Delivery](SPEC.md#webhook-delivery) | Backlog drain time, signed and unsigned receiver observations, retry and DLQ receipts, and the audited disposition of uncertain sends and replay requests. |
| [Export](SPEC.md#export) | C-11 authorized download and denial results, plus C-10 measurements and recovery of the original job after a lost ready write across D1, R2 and Workflow state. |
| [Optional Assistant](SPEC.md#optional-assistant) | C-09 disabled on every candidate, including after rollback. When enabled, also supply admission, provider, rotation and current tool-authorization evidence. |

For a **disabled** deployment, run without provider credentials and record the disabled response and zero provider dispatches. Mark provider load, quota contention, provider credential rotation and enabled-state recovery inapplicable. An **enabled** deployment retains that baseline and adds near-cap performance, quota-outage denial, credential rotation, current permission checks on every tool read, and the original receipt for a retry across rollback and UTC midnight. Verify one charge and at most one initial provider dispatch. Reopening requires current provider approval and tool permissions. Recover trusted original-window receipts or reject admissions from the affected window and resume in a fresh UTC window. [Assistant qualification by mode](phase/03-production/spec.md#assistant-qualification-by-mode)

Record each applicable result with its candidate and environment, MVP source case, approved target or invariant, observed result, redacted evidence, owner and disposition. With optional application telemetry off, verify each applicable alert reaches its on-call recipient. A missing result, failed invariant or missed target keeps the affected gate open. Numeric objectives await approval and hosted results await measurement. [Production task register](phase/03-production/tasks.md#c-10-evidence-record)

### Rehearsal fixture retirement

After O04 records the release decision and retains the evidence, revoke temporary rehearsal access. Core can retire lineage rows and rehearsal stores once readers, pins, pending work and recovery dependencies clear. Transfer can retire report objects, upload fixtures and isolated buckets after checking exact generations, live references, active reservations and signed-URL expiry. Keep uncertain objects quarantined.

Keep old entrypoints and compatible readers until in-flight work is drained or quarantined, the reader inventory is clear and the rollback window closes. Preserve original fingerprinted UI assets while open pages or supported rollback readers can still request them. Retain recovery points, redacted receipts, pinned generations and required key or vault versions through their applicable recovery windows. Record each fixture’s disposition and the owner and reason for anything retained. [Roadmap handoff register](ROADMAP.md#development-handoffs-and-temporary-work)
