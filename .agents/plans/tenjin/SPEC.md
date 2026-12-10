# Technical specification

Status: proposed. MLflow 3.18.0 is the compatibility oracle. Trace flows and ownership through the [recommended Worker seams](worker-seams/index.md). The [earlier seam inventory](seams/index.md) is a historical baseline.

## API and identities

The public API provides pinned experiment, run, metric, dataset lineage, logged model, registered model, version, alias, artifact and registry webhook endpoints. Match upstream paths, methods, JSON field names, errors, filter grammar, page tokens and ordering for each supported operation. Implement the server-information responses consumed by the pinned client. The [method-level contract](worker-seams/contracts.md#mlflow-3180-public-routes) identifies the selected routes, wire fields, retry classes and deferred surfaces. Scorers, gateway APIs and deprecated stages are deferred.

Browser users authenticate through Cloudflare Access. Validate Access assertions and map identities to admin, engineer or viewer. CI uses a revocable scoped bearer credential accepted through the SDK's tracking token configuration. Authorization is checked before every metadata read, write and presigned URL issuance. Artifact keys are derived from authorized resource IDs and normalized paths. The public [MLflow Gateway](workers/gateway.md) routes requests and private [Metadata Core](workers/core.md) owns authorization, grants and audit.

## Data and consistency

D1 is the initial authority for experiments, runs, metric history and latest values, params, tags, logged models, registry versions, aliases, settings, grants, audit and outbox. One transaction includes each mutation, FTS index update and corresponding webhook outbox entry. Params follow upstream immutability and identical retries. Version allocation and alias replacement are atomic. Asynchronous jobs use stable operation IDs, record attempts, and acknowledge queue messages only after their durable result commits. UI reads following writes use the D1 primary.

Separate R2 bindings designate application exports, model bundles and experiment artifacts. A stable `mlflow-artifacts:` URI resolves to authorized storage keys, while short-lived signed URLs carry bytes directly to R2. Version 3.18.0 uses a 500 MiB default multipart threshold, exceeding the 100 MB Free/Pro zone request limit. Advertise and implement presigned-only multipart support, including create, part URLs, complete, abort and discovery, then qualify it with the unchanged client. Do not assume a successful upload until completion and verification succeed. [SDK defaults](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/environment_variables.py) · [Worker limits](https://developers.cloudflare.com/workers/platform/limits/)

External S3, Azure Blob and Hugging Face URIs are stored as references with any provided provider version. Users resolve them with provider credentials and tooling. Age-based R2 lifecycle moves managed data from Standard to Infrequent Access. Retention and deletion policies must protect live model references. R2 has no separate cold class in this design. [R2 storage classes](https://developers.cloudflare.com/r2/buckets/storage-classes/)

## Search and UI

The SSR Worker renders authorized experiment, run, logged model, registered model and version views. Retain upstream interaction patterns and Apache notices. Remove GenAI navigation and experiment traces. The Tenjin search endpoint combines FTS5 name and description search with indexed tag key predicates. `tag:foo.bar` requires a key and `tag:foo.bar=baz` requires an exact value. Text, tag terms and filter chips combine with AND, and the URL carries filters and pagination. Escape and bind query inputs, define parse errors, and maintain search updates in the same transaction as source metadata. MLflow's own search endpoints retain upstream grammar independently of this UI syntax. [D1 FTS5](https://developers.cloudflare.com/d1/sql-api/sql-statements/)

## Settings and assistant

Browser admins manage webhook registrations, app telemetry, storage profiles and LLM connection metadata. SDK clients may administer Registry webhooks only with an explicit CI grant. Deployment-managed secret references provide provider credentials. Audit settings changes without recording credentials. App telemetry and Assistant default off. The optional Assistant has read-only tools subject to the requesting user's authorization, a system prompt limited to experiment and registry tasks and no GenAI application workflows. A Durable Object atomically records each admission against the organization’s UTC-day cap. A retry uses the original actor, request ID and UTC day across midnight. An admitted provider failure consumes its charge. Cost accounting and MLflow Gateway budget APIs are deferred. [Assistant release criteria](#optional-assistant)

## Failures and operation

A D1 write must succeed before success is returned. An outbox relay can retry publication without replaying the business transaction. Core allocates a stable delivery ID per event, subscribed webhook and replay generation. Consumers deduplicate by delivery ID. Dispatch and attempt outcomes advance independently. Use MLflow's optional signing contract for delivery and synchronous tests. An unsigned subscription omits the signature header. A signed subscription with an unavailable key withholds the send. An audited replay creates a new delivery generation. Workflows coordinate export and abandoned-upload reconciliation. Recovery must reconcile metadata and object state before reopening write admission. D1's documented database size and serialized query throughput make representative metric ingestion a release gate. [Queues delivery](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)

## Endpoint and conformance inventory

| Family | Required operations | Compatibility checks |
| --- | --- | --- |
| Experiments | Create, retrieve, update, search, delete, restore and tags | Default experiment behavior, lifecycle visibility, filter grammar, ordering and page tokens |
| Runs | Create, get, update, delete, restore, search, batch logging and metric history | Immutable params, duplicate metric and tag behavior, latest metric selection, batch limits and failure atomicity |
| Dataset and model lineage | Run inputs and outputs, logged model create, get, search, update, finalize, tags and parameters | Source-run relationship, model status and logged model artifact location |
| Registry | Registered model and model version create, get, update, delete, search and tags; alias set, get and delete; download URI | Concurrent version allocation, source linkage, aliases, deleted entities and documented errors |
| Artifacts | List, upload, download, delete, multipart create, completion, abort and capability discovery | Paths, empty objects, multipart part signatures, URL expiry, interrupted transfers and completion semantics |
| Webhooks | Create, get, list, update, delete and test for registry event types | Event body, signed and unsigned headers, synchronous test, fan-out and duplicate delivery |

The [interface catalog](worker-seams/contracts.md) defines the public and private contracts. Compare each selected route to MLflow 3.18.0 before claiming compatibility. Managed version download URIs address an immutable path-to-generation snapshot, including during URL renewal. The [recovery tables](worker-seams/recovery.md) and [operating requirements](worker-seams/operations.md) define expected fault outcomes and release evidence.

## Data sensitivity and access

Run parameters, model tags, descriptions, artifact paths and metric names may contain internal project information. Artifact bytes may contain training data or proprietary weights. Provider credentials, signing keys, webhook secrets and CI tokens are confidential. Avoid including secret values or uploaded content in logs and audit events. Grant viewer reads and downloads, engineer tracking and registry mutations, and admin settings and identity operations. CI grants are scoped to explicitly approved operations and may be independently revoked. All roles are organization-scoped in the first release.

Artifact uploads can succeed while a client fails before finalizing the model. Persist an upload operation identity, resource ownership and expiry, reconcile outstanding multipart state, and keep model status consistent with the actual completed object. A version may refer to a managed logged model or an external URI. Exposing the external reference does not imply Tenjin has validated the provider's availability or credentials.

## Worker service ownership

Public SSR UI and MLflow Gateway route authorized operations to private Metadata Core, Artifact Transfer, Webhook Delivery, Export and optional Assistant Workers. Only Core binds to D1 and writes business metadata, authorization, FTS, outbox and job state. Artifact Transfer binds to model and experiment R2 buckets and signs transfers. Webhook Delivery owns its secret vault DO and queue consumers. Export owns the exports R2 binding and Workflow. Assistant owns its provider credential and quota DO.

Core commits the Registry mutation and outbox together, then its scheduled relay publishes delivery IDs. Webhook Delivery records outcomes through Core before Queue settlement. Export and reconciliation Workflows run within their owning Workers. Upload completion across R2 and D1 uses durable intent and reconciliation. See the [binding inventory](worker-seams/architecture.md) and [step-level flows](worker-seams/flows.md).

## Production C-10 release criteria

M04 supplies the hosted pilot baseline. On the named Production candidate, O04 reruns C-01 through C-08, C-11, C-09 disabled and, for an enabled Assistant, C-09 enabled. C-10 also requires capacity at the approved workload, independent-store restore, mixed-version rollback and applicable lifecycle and credential-rotation evidence. Use the sanitized M02 fixture expectations from M04. Correlate lineage reads by their rehearsal labels and IDs, report downloads by the published generation, and the separate upload by its original ID, generation and expected digest. O04 follows O03 and O05 and requires separate O02 and O03 results per participating Worker and case. For O02, record the recovery point, measured loss, reopening authorizer and elapsed recovery time against approved objectives. For O03, record the version pair, rollback trigger, in-flight IDs, client observations and durable outcomes during rollout and after reversal. [Roadmap release gates](ROADMAP.md#production-release-criteria-by-worker) · [Feature qualification](FEATURES.md#production-qualification)

### SSR UI

Authenticated Registry and Experiments journeys must meet their latency and error targets. Restored permissions must scope HTML, hydration, counts and suggestions to the current user. A page opened before rollback must load its original assets and reject invalid browser mutations. Only fingerprinted assets may enter shared caches. Both views must remain usable during an Export or Assistant outage.

For O02, once downloads reopen for the verified HTML report, the authorized browser must download it as an attachment. Compare the observed download with Transfer’s response header. For O03, repeat from a page opened before rollback using its original fingerprinted assets and from a newly rendered page after reversal. On both, the header and browser behavior must agree. In both rehearsals, any offered inline preview requires an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. [UI rehearsal](phase/03-production/plan.md#ssr-ui)

### MLflow Gateway

Under the approved traffic mix, the stock MLflow 3.18.0 client must receive the specified discovery response, fields, errors and pagination across supported Gateway and private Worker versions. Fenced writes and unsupported proxy transfers must return compatible failures. Restored authorization must deny a revoked CI token. Losing a create response after Core commits must cause no second automatic allocation.

After Core reopens in O02, an authorized SDK read must return the three lineage relationships Core verified against the rehearsal labels. For O03, reads through supported outgoing and incoming Gateway/Core versions must agree with the same durable records during rollout and after reversal. Record the SDK completion and abort observations under the original upload ID so Core and Transfer can compare them with their receipts. [Gateway rehearsal](phase/03-production/plan.md#mlflow-gateway)

### Metadata Core

Concurrent metric ingestion, Registry writes, scoped FTS reads, export paging and relay must meet commit, storage headroom and backlog targets. Reopen D1 reads and writes only after verifying current revocations, version allocation, source pins, FTS and atomic creation of one delivery record per intended subscriber. Reject stale claims. A late dispatch update must preserve the consumer’s terminal result.

Before reopening metadata in O02, verify the run’s dataset input, the logged model’s source run and the Registry version’s model reference for the labeled rehearsal IDs. Compare Core’s records with the authorized Gateway read after reopening. During O03 rollout and after reversal, those same relationships must survive reads from both supported versions. In each rehearsal, Core’s terminal catalog receipt must identify exactly one publication for the original verified upload generation. [Core rehearsal](phase/03-production/plan.md#metadata-core)

### Artifact Transfer

Both buckets must meet signing, transfer and reconciliation targets. All files in a pinned model must retain their digests through alias movement, URL renewal and transition to Infrequent Access. Deny renewal after revocation.

**O02 restore.** Fence signing and purge. Restore D1 at the point with the original completion intent and no catalog publication while R2 retains the completed generation. Once authorized, deliver the SDK abort and let the hosted reconciliation Workflow recover the original attempt. Match its digest to the fixture and its generation to Core’s terminal receipt for one publication. Quarantine uncertain generations. Reopen signing and downloads for verified generations only. A fresh URL for the report requires current authorization. Reopen purge last after verifying exact generations, live references and reservations.

**O03 rollback.** Reverse versions between R2 completion and D1 publication, deliver the abort and repeat reconciliation. The original upload ID, generation and digest must still match the SDK observations and Core’s single publication. For the O02 report download and both O03 page downloads, verify `Content-Disposition: attachment` on the actual response and pair it with the UI’s browser result. [Artifact rehearsal](phase/03-production/plan.md#artifact-transfer)

### Webhook Delivery

The backlog must drain within the approved window. Signed and unsigned subscriptions and synchronous tests must preserve the pinned wire behavior. Withhold a send if its configured signing key is unreadable. Automatic retries must keep the subscriber’s delivery ID, and late relay or DLQ receipts must preserve success. Hold uncertain external POSTs for audited disposition. An authorized replay creates a new generation. [Webhook rehearsal](phase/03-production/plan.md#webhook-delivery)

### Export

Concurrent generation and downloads must meet their targets alongside interactive Core traffic. Restore and rollback must recover the original job from verified chunks and its manifest after loss of the D1 ready write. Withhold partial or mismatched output and deny a completed download after revocation. C-11 verifies authorized logical retrieval. C-10 proves recovery when D1, R2 and Workflow state are restored independently. [Export rehearsal](phase/03-production/plan.md#export)

### Optional Assistant

| Applicability | Required outcome |
| --- | --- |
| Disabled on every candidate | Without provider credentials, the caller receives the disabled result and the provider receives zero calls, including after rollback. For a disabled deployment, record provider load, quota contention, provider credential rotation and enabled-state recovery as inapplicable. |
| Additionally when enabled | Measure quota contention and provider latency near the cap. Deny admission when quota is unavailable. Reauthorize each tool read and verify provider credential rotation. After an admitted timeout, repeat the same actor and request ID across rollback and UTC midnight. The original admission must retain one charge and at most one initial provider dispatch. |

Before reopening provider dispatch, verify current provider approval and tool permissions. Use trusted receipts for the original UTC window. If they cannot be recovered, reject admissions from the affected window and resume in a fresh UTC window. Retain both C-09 results for an enabled candidate. [Assistant rehearsal](phase/03-production/plan.md#optional-assistant)

### Rehearsal fixture retirement

After O04 records its decision and retains the separate restore and rollback evidence, revoke temporary rehearsal access. Retire disposable fixtures as their dependencies clear. Rehearsal lineage rows and stores remain available while readers, pins, pending work or recovery depend on them. Report and upload objects are eligible for retirement only after Transfer verifies the exact generations, live references, active reservations and signed-URL expiry. Uncertain objects stay in quarantine.

Retain compatible entrypoints and schema readers through the rollback window until their work drains or is quarantined and their reader inventory is clear. Preserve original UI assets while open pages or rollback readers need them. Keep recovery points, redacted receipts, pinned generations and required key versions through the applicable recovery windows. Record the disposition of retired fixtures and the owner and reason for each retained item. [Production retirement criteria](phase/03-production/spec.md#rehearsal-fixture-retirement) · [Rehearsal handoff](PLAN.md#rehearsal-fixture-retirement)

## Criteria for further Worker separation

The [Worker seam decision table](PLAN.md#further-seam-decisions) describes conditional candidates and their evidence. Core remains the sole authoritative D1 writer in the provisional design. Any future outbox relay uses restricted Core operations and stable IDs. Artifact subdivisions retain Core generation and purge claims and require enforceable per-bucket credentials. A separate search index is a derived copy subject to live Core authorization and freshness requirements. A Tracking and Registry split requires qualified source-retention, deletion-exclusion and recovery protocols before its two authorities can replace the current shared transaction.

Separate webhook administration, artifact reconciliation, identity policy and export download are candidates when their specific operational ownership or privilege criteria are met. For each promoted seam, specify caller and audience, scoped grants, store bindings, authoritative writers, mutation and settlement ordering, idempotency, failure behavior and mixed-version rollout. [Candidate flows and security](worker-seams/further-seams.md)
