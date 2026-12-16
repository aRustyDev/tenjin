# Flows and data ledger

[Companion index](index.md) · [Architecture](architecture.md) · [Security](security.md) · [Interface catalog](contracts.md) · [State transitions](recovery.md)

## 2. Full flowchart map

The map merges the logical flows below at the points where one operation hands work to another. The node IDs carry through to the individual diagrams and data notes. The public access checks in F00 apply to every browser and SDK operation, including retries and new URL requests.

```mermaid
flowchart TB
  subgraph F00["F00 · Browser and SDK ingress"]
    U00[Browser] --> A00[Access and SSR route checks]
    S00[MLflow SDK] --> G00[Gateway route and request checks]
    A00 --> C00[Core validates credential and live scope]
    G00 --> C00
    C00 -->|Denied| Z00[Safe error]
    C00 -->|Allowed| D00[Authorized operation or delegated grant]
  end

  subgraph F01["F01 · Read and search"]
    R10[Select entity and query grammar] --> R11{Valid query?}
    R11 -->|No| R1X[Parse or request error]
    R11 -->|Yes| R12[Core reads scoped D1 rows and FTS]
    R12 --> R13[SSR page or MLflow response]
  end

  subgraph F02["F02 · Tracking and logged models"]
    T20[Normalize tracking command] --> T21[Validate lifecycle, lineage and batch rules]
    T21 --> T22[Core commits D1 changes and FTS]
    T22 -->|Commit| T23[MLflow result]
    T21 -->|Invalid| T2X[MLflow error]
    T22 -->|Failed| T2X
  end

  subgraph F03["F03 · Registry and aliases"]
    M30[Normalize Registry command] --> M31[Check live model and source reference]
    M31 --> M32[Core commits version, alias or tag with FTS and outbox]
    M32 -->|Commit| M33[MLflow result]
    M31 -->|Invalid or conflict| M3X[MLflow error]
    M32 -->|Failed| M3X
  end

  subgraph F04["F04 · Managed upload"]
    A40[Discover capabilities and authorize upload] --> A41[Reserve logical path and generation in Core]
    A41 --> A42[Create R2 multipart upload and record ID]
    A42 --> A43[Return signed part URLs]
    A43 --> A44[SDK PUTs parts to R2]
    A44 -->|Complete request| A45[Claim completion, complete R2 and verify]
    A45 -->|Verified| A46[Commit available generation in Core]
    A46 --> A47[MLflow completion response]
    A42 -->|Uncertain| A4X[Retain state for recovery]
    A44 -->|Abort or expiry| A4X
    A45 -->|Uncertain| A4X
    A46 -->|Commit failed| A4X
  end

  subgraph F05["F05 · Resolve, list and download"]
    M50[Resolve artifact root or model version and alias] --> M51{Reference kind}
    M51 -->|External| M52[Return provider URI for caller resolution]
    M51 -->|Managed| M53[Read catalog and check object scope]
    M53 -->|List| M54[Return authorized listing]
    M53 -->|GET| M55[Verify object and sign exact generation]
    M55 --> M56[Client GETs from R2]
    M56 -->|Expired URL for same version root| M53
    M53 -->|Missing or denied| M5X[Safe compatible error]
  end

  subgraph F06["F06 · Delete, reconcile and transition"]
    K60[Authorized delete or abort] --> K61[Record tombstone or abort intent in Core]
    K62[Artifact Cron] --> K63[Start Reconcile Workflow and claim eligible work]
    K61 --> K63
    K63 --> K64{Inspect ledger and R2 state}
    K64 -->|Verified completion intent| K65[Recover available generation]
    K64 -->|Safe to remove| K66[Abort multipart or purge exact generation]
    K64 -->|Referenced, active or uncertain| K6X[Skip, retry or flag for review]
    K65 --> K67[Core records outcome]
    K66 --> K67
    K68[Operator bucket lifecycle rule] --> K69[R2 transitions eligible objects to IA]
  end

  subgraph F07["F07 · Admin and webhook test"]
    J70[Authorize admin operation] --> J71{Operation}
    J71 -->|Read| J72[Return redacted settings]
    J71 -->|Settings or CI change| J73[Commit settings, grants or digest and audit]
    J71 -->|Webhook secret change| J74[Stage encrypted version in DO]
    J74 --> J73
    J71 -->|Webhook test| J75[Send synthetic event under egress policy]
    J75 --> J76[Record result and return synchronous response]
    J71 -->|Replay| J77[Commit audited delivery intent]
    J74 -->|Commit failed| J7X[Expire unused secret version]
  end

  subgraph F08["F08 · Outbox and webhook delivery"]
    H80[Core Cron leases committed delivery] --> H81[Publish delivery ID to Queue]
    H81 -->|Publish failed or uncertain| H80
    H81 -->|Confirmed| H88[Record dispatch under relay lease]
    H81 -->|Broker delivery| H82[Queue invokes Webhook Delivery]
    H82 --> H83[Claim and recheck endpoint revision]
    H83 -->|Eligible| H84[Apply committed signing mode and POST]
    H83 -->|Terminal or revoked| H85[Record or confirm terminal state, then ack]
    H84 -->|Delivered or terminal| H85
    H84 -->|Retryable| H86[Record attempt and retry]
    H86 -->|Remaining| H82
    H86 -->|Exhausted| H87[DLQ records terminal outcome, then ack]
  end

  subgraph F09["F09 · Export and download"]
    E90[Admin request or export schedule] --> E91[Core commits export job]
    E91 --> E92[Export Cron starts stable Workflow instance]
    E92 --> E93[Read scoped pages and write R2 chunks]
    E93 -->|Pages remain| E93
    E93 -->|Finished| E94[Write and verify immutable manifest]
    E93 -->|Unrecoverable or revoked| E9X[Mark failed and withhold partial output]
    E94 --> E96[Core marks verified job ready]
    E96 -->|Write uncertain| E94
    E96 --> E95[Reauthorize and stream completed export]
  end

  subgraph F10["F10 · Optional Assistant"]
    L00[Authorize feature, user and provider profile] --> L01[Quota DO atomically admits request]
    L01 -->|Denied or unavailable| L0X[Return quota or unavailable error]
    L01 -->|New admission| L02[Call approved provider with limited context]
    L01 -->|Repeated request ID| L04[Return admission status without second call]
    L02 -->|Read tool| L03[Core reauthorizes and returns allowlisted fields]
    L03 --> L02
    L02 -->|Answer or failure| L05[Return result and emit redacted outcome]
  end

  D00 --> R10 & T20 & M30 & A40 & M50 & K60 & J70 & E90 & L00
  T23 -.->|Logged-model URI| A40
  A47 -.->|Available artifacts| M30
  A4X -.->|Reconciliation candidate| K63
  M33 -.->|Model resolution| M50
  M32 -.->|Committed delivery only| H80
  J77 -.-> H80
```

## 3. Per-flow charts and data ledger

**Notation.** `R` means read and `W` means durable mutation. Unless indicated otherwise, Core is the D1 reader and writer. Treat user-supplied strings and files as potentially sensitive even when their field names appear harmless.

### F00 · Authenticate and route — SSR UI, MLflow Gateway, Metadata Core

```mermaid
flowchart LR
  U00[Browser] --> A00[Access assertion and SSR route checks]
  S00[SDK] --> G00[Bearer and MLflow route checks]
  A00 --> C00[Core validates credential and live scope]
  G00 --> C00
  C00 -->|Denied| Z00[Safe error]
  C00 -->|Allowed| D00[Execute or issue narrow grant]
```

| Step | Data, store, and mutation |
|---|---|
| `A00`, `G00` | Access assertion or SDK bearer, method, route, and request ID are transient. Enforce same-origin CSRF protection for browser mutations. Authenticate again on subsequent public requests. |
| `C00` | **R** Access signing keys and D1 grants or token digest. Verify issuer, audience, expiry, and subject for users. Check token digest, active status, and exact scope for CI. Resolve org and resource from trusted records. |
| `D00`, `Z00` | Core executes metadata work directly. For a private operation routed through UI or Gateway, issue a short-lived grant bound to service audience, actor, org, exact action and resource, and request or job ID. Target Workers verify the grant. Core rechecks live scope on protected state transitions. Log sanitized outcomes and opaque IDs. |

The only recipients of original credentials are the relevant ingress and Core authentication path. Strip client-supplied internal identity headers. Private Workers get no custom domain, route, `workers.dev`, or version URL. [Access JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) · [Worker version URL settings](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)

### F01 · Read, browse, and search — SSR UI, MLflow Gateway, Metadata Core

```mermaid
flowchart LR
  R10[Get or search an entity] --> R11{Valid query and cursor?}
  R11 -->|No| R1X[Safe validation error]
  R11 -->|Yes| R12[Read authorized rows, tags and FTS]
  R12 --> R13[Render or return page and next cursor]
```

| Step | Data, store, and mutation |
|---|---|
| `R10`, `R11` | Transient entity scope, query, tag chips, sort, and cursor. Tenjin parses text, `tag:key`, and `tag:key=value` as AND terms. Gateway uses pinned MLflow grammar and pagination. |
| `R12` | **R** D1 metadata, FTS5, tags, and resource authorization. Apply scope before ranking, paging, counts, or tag suggestions. Use primary reads where a write must be visible immediately. |
| `R13` | Return an allowed field projection and a cursor bound to the query and scope. Search text and results can contain internal identifiers or PII. Exclude them from logs and shared caches. No authoritative write. |

### F02 · Experiments, runs, and logged models — MLflow Gateway, Metadata Core

```mermaid
flowchart LR
  T20[Experiment, run, metric or logged-model command] --> T21[Validate lifecycle, lineage and batch]
  T21 -->|Invalid| T2X[MLflow error]
  T21 --> T22[Atomic D1 write]
  T22 -->|Commit| T23[Return entity, status or artifact URI]
  T22 -->|Failure or conflict| T2X
```

| Step | Data, store, and mutation |
|---|---|
| `T20`, `T21` | **R** D1 experiment, run, logged model, input/output lineage, grants and lifecycle. Validate IDs, param immutability, batch limits, and ownership. Metrics, params, dataset names, and tags can hold proprietary values or PII. |
| `T22` | **W** D1 source rows, metric history and latest values, tags, lineage, lifecycle, and affected FTS entries within one transaction. Keep create, update, soft delete, restore, and logged-model finalization under the same writer. |
| `T23`, `T2X` | Return the pinned result or error. Identical param and metric retries follow upstream semantics. Treat an ambiguous create response according to the endpoint’s verified retry contract. Transfer bytes through F04 using the issued logical artifact URI. |

### F03 · Register, version, tag, and alias a model — MLflow Gateway, Metadata Core

```mermaid
flowchart LR
  M30[Registry mutation] --> M31[Validate model, target and source]
  M31 -->|Invalid or conflict| M3X[MLflow error]
  M31 --> M32[Atomic Registry, FTS and outbox write]
  M32 -->|Commit| M33[Return Registry result]
  M32 -->|Failure| M3X
  M32 -.->|Committed event only| H80[Webhook relay]
```

| Step | Data, store, and mutation |
|---|---|
| `M30`, `M31` | **R** D1 registered model, version, alias, source run or logged model, and managed catalog state. Validate a managed source against available generations. For external references, validate an allowed scheme and a credential-free URI, retaining the provider revision when supplied. |
| `M32` | **W** D1 version allocation, immutable managed generation references, alias or tag changes, lifecycle, affected FTS, and supported webhook events. Snapshot subscribed target IDs and configuration revisions in the same commit. Concurrent version creates allocate unique versions. Purge and new references exclude one another through Core’s conditional state transitions. |
| `M33`, `M3X` | Return only after the transaction commits. Registry remains usable if delivery is down. Aliases and source pointers are sensitive because they can change which weights downstream clients load. Audit alias changes with opaque actor and model IDs. |

### F04 · Managed multipart upload — MLflow Gateway, Metadata Core, Artifact Transfer

```mermaid
flowchart LR
  A40[Discover presigned support and authorize create] --> A41[Reserve logical path and object generation]
  A41 --> A42[Create multipart upload and record ID]
  A42 --> A43[Return exact part URLs]
  A43 --> A44[SDK PUTs parts directly to R2]
  A44 -->|Authorized complete| A45[Claim completion, complete R2 and verify]
  A45 -->|Verified| A46[Publish available generation in D1]
  A46 --> A47[Return success]
  A42 -->|Uncertain| A4X[Retain recoverable state]
  A44 -->|Abort or expiry| A4X
  A45 -->|Uncertain| A4X
  A46 -->|Commit failed| A4X
```

| Step | Data, store, and mutation |
|---|---|
| `A40`, `A41` | **R** D1 owning experiment, run or logged model, and storage profile. **W** an upload reservation with actor/client, normalized path, generation, part count, expiry, and target bucket. Derive the physical key from trusted IDs. |
| `A42`, `A43` | **W** R2 multipart state, then **W** its upload ID in the D1 ledger before returning credentials. The URL signs the method, bucket, key, upload ID, and part number. URLs are bearer capabilities and stay out of durable records. |
| `A44` | **W** R2 staged bytes. The SDK sends part numbers and ETags back on completion. Discard any echoed URL fields. |
| `A45`, `A46` | **W** a conditional D1 completion intent, then **W** the completed R2 object at the reserved generation. Check R2 size and available integrity evidence. **W** the catalog’s current logical pointer and terminal upload state together. A Registry version already pinned to an earlier generation keeps its original bytes. |
| `A4X` | If R2 completes and catalog publication fails, a subsequent SDK abort preserves the completion claim and exact object. A lost response or interrupted commit leaves the durable intent for F06. Repeated completion returns the established result when possible. Completion and abort use competing conditional claims. |

The stock SDK requests multipart credentials up front and uses one part even for an empty file in presigned-only mode. Test empty files, multipart sizes, and URL lifetimes against the unchanged client before accepting this seam as compatible. A multipart ETag is an object identifier for reconciliation. It is insufficient by itself as a full-content checksum. [MLflow 3.18.0 artifact client](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/store/artifact/http_artifact_repo.py) · [R2 multipart behavior](https://developers.cloudflare.com/r2/objects/upload-objects/) · [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

### F05 · Resolve, list, and download — Metadata Core, Artifact Transfer

```mermaid
flowchart LR
  M50[Resolve artifact root or alias to version] --> M51{Reference kind}
  M51 -->|External| M52[Return provider URI]
  M51 -->|Managed| M53[Read catalog and authorize path]
  M53 -->|List| M54[Return visible catalog entries]
  M53 -->|Get| M55[Check R2 and sign exact generation]
  M53 -->|Denied or missing| M5X[Safe compatible error]
  M55 --> M56[Browser or SDK GETs R2 object]
  M56 -->|Expired URL for same version root| M53
```

| Step | Data, store, and mutation |
|---|---|
| `M50`–`M53` | **R** D1 alias, version, artifact root, object generation, and live grant. Resolve aliases to concrete versions and return its immutable artifact root for the rest of the load. Directory membership and path-to-generation mappings are fixed. On renewal reauthorize the same generation. A new load may resolve the alias again. External URI resolution uses the caller’s tooling and provider credentials. |
| `M54`–`M56` | **R** D1 published catalog for listing and R2 object metadata for signing. Return a short-lived exact-generation GET with size when available. The client reads R2 directly. No authoritative write. Reauthorization is required when the client requests a fresh URL. An issued URL can remain usable until expiry. |

Serve untrusted HTML or rich reports as attachments by default. Any inline preview needs an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. Model binaries are opaque to Tenjin. [MLflow 3.18.0 signed download and retry](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/store/artifact/http_artifact_repo.py)

### F06 · Delete, reconcile, and apply lifecycle — Metadata Core, Artifact Transfer

```mermaid
flowchart LR
  K60[Authorized delete or abort] --> K61[Core records intent]
  K62[Cron] --> K63[Start Workflow and claim eligible records]
  K61 --> K63
  K63 --> K64{What do D1 and R2 show?}
  K64 -->|Completion intent and verified object| K65[Recover catalog publication]
  K64 -->|Expired or unreferenced and eligible| K66[Abort or purge reserved generation]
  K64 -->|Active, referenced or uncertain| K6X[Skip, retry or flag]
  K65 --> K67[Record outcome]
  K66 --> K67
  K68[Operator lifecycle rule] --> K69[R2 transitions Standard to IA]
```

| Step | Data, store, and mutation |
|---|---|
| `K60`, `K61` | **R** D1 scope, upload state and version references. **W** abort intent or a logical deletion tombstone. Hide tombstoned paths immediately. Reject deletion of live registered model sources. |
| `K62`–`K64` | **W** Workflow instance and D1 claim. **R** ledger, leases, exact generation, current references, and R2 state. Workflow inputs and checkpoints carry IDs and cursors. |
| `K65`–`K67` | **W** recovered catalog state or R2 abort/delete plus a D1 terminal outcome. Core reserves purge before Artifact Transfer deletes. If Core cannot establish ownership or prove that a generation is eligible, retain it for investigation. |
| `K68`, `K69` | Operators manage bucket policies. R2 changes storage class for eligible prefixes and expires incomplete multipart uploads. Live model data has no age-based deletion rule. |

An upload created in R2 before its ID reaches D1 can expire through the bucket’s incomplete multipart rule. A completed object requires reconciliation against the reserved generation and durable intent. There is no cross-store transaction between D1 and R2. [R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) · [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/)

### F07 · Admin settings, credentials, webhook configuration and test — SSR UI, MLflow Gateway, Metadata Core, Webhook Delivery

```mermaid
flowchart LR
  J70[Authorize administrator] --> J71{Operation}
  J71 -->|Read| J72[Return redacted settings]
  J71 -->|Settings or CI identity change| J73[Commit change and audit]
  J71 -->|Webhook secret change| J74[Stage encrypted secret version]
  J74 --> J73
  J74 -->|Metadata commit failed| J7X[Reclaim unused version]
  J71 -->|Webhook test| J75[Send synthetic event via approved egress]
  J75 --> J76[Record result and respond synchronously]
  J71 -->|Replay| J77[Commit audited delivery intent]
```

| Step | Data, store, and mutation |
|---|---|
| `J70`–`J73` | **R/W** D1 settings, storage profiles, provider connection references, roles and CI grants. Audit alongside each change. CI credentials are returned once on issuance and stored as keyed digests. Browser admins manage app settings. Only explicitly granted CI clients can use MLflow webhook administration. |
| `J74`, `J7X` | MLflow’s optional inline webhook secret passes through Gateway and Webhook Delivery in memory. **W** an encrypted version in the webhook-scoped DO using a deployment-managed key. **W** only its opaque reference in D1. When the metadata commit fails, reclaim the unused version after checking references. |
| `J75`, `J76` | **R** current approved receiver, active configuration and signing mode. Read the vault version only for a signed subscription. A missing configured secret withholds the send. Send a synthetic event and return the pinned response shape synchronously. **W** a redacted result and audit. Exclude unrestricted receiver response bodies from audit and logs. |
| `J77` | **W** an audited replay generation for a failed delivery. Recheck the authorized receiver and current configuration before delivery. |

UI settings control application behavior such as telemetry enablement and connection selection. Cloudflare bindings, lifecycle rules, and deployed keys are operator-managed. Webhook creation and testing require an approved HTTPS origin and approved destination policy. Validate that policy on every send and disallow redirects. [MLflow webhook administration, test response, and signatures](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/webhooks/delivery.py)

### F08 · Relay, deliver, retry, and dead-letter — Metadata Core, Webhook Delivery

```mermaid
flowchart LR
  H80[Core Cron leases committed delivery intent] --> H81[Publish delivery ID to Queue]
  H81 -->|Failed or uncertain| H80
  H81 -->|Confirmed| H88[Record dispatch under relay lease]
  H81 -->|Broker delivery| H82[Queue consumer receives ID]
  H82 --> H83[Claim attempt and recheck endpoint]
  H83 -->|Already terminal or revoked| H85[Confirm durable terminal state, then ack]
  H83 -->|Eligible| H84[Apply committed signing mode and POST]
  H84 -->|Success or terminal failure| H85
  H84 -->|Retryable failure| H86[Persist attempt, then retry]
  H86 -->|Retries remain| H82
  H86 -->|Retries exhausted| H87[DLQ consumer records outcome, then ack]
```

| Step | Data, store, and mutation |
|---|---|
| `H80`, `H81`, `H88` | **R/W** D1 outbox lease and dispatch state. **W** a Queue message containing delivery ID and schema version. A confirmed publish permits a fenced dispatch update independent of consumer outcome. A consumer may settle before this update. An ambiguous publish can produce a duplicate ID. |
| `H82`, `H83` | **R/W** D1 delivery lease and attempt, scoped by event, webhook, and replay generation. Compare the saved configuration revision with the current one. Suppress delivery to a changed or disabled endpoint. A live lease on nonterminal work causes a delayed retry. |
| `H84` | **R** D1 event snapshot and committed signing mode. Signed subscriptions read the referenced DO version and sign the exact body. Unsigned subscriptions omit the signature and retain the delivery ID and timestamp. The plaintext secret, signature, exact payload bytes and response are transient. The approved receiver gets only fields in the pinned event schema. |
| `H85`–`H87` | **W** D1 delivery outcome before asking the Queue broker to ack or retry. The DLQ consumer records exhausted work without overwriting an existing successful result. The broker owns settlement and routing to the DLQ. |

Queue delivery is at least once. Tenjin can deduplicate its own state changes. A crash after the receiver accepts a request but before Tenjin persists the outcome can still cause a repeated POST. [Queue delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) · [Dead-letter queues](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/)

### F09 · Export application data and download — Metadata Core, Export

```mermaid
flowchart LR
  E90[Admin request or scheduled export] --> E91[Commit authorized job in Core]
  E91 --> E92[Export Cron starts Workflow by job ID]
  E92 --> E93[Read scoped page and write R2 chunk]
  E93 -->|More pages| E93
  E93 -->|Finished| E94[Write and verify immutable manifest]
  E93 -->|Revoked or terminal failure| E9X[Mark failed and hide partial data]
  E94 --> E96[Core marks verified job ready]
  E96 -->|Write uncertain| E94
  E96 --> E95[Reauthorize download and stream it]
```

| Step | Data, store, and mutation |
|---|---|
| `E90`–`E92` | **W** D1 job ID, initiating principal, entity scope, upper bound, requested fields, and state. The private Export Cron claims jobs and starts the Workflow with a stable instance ID. Recover unstarted jobs from D1. |
| `E93` | **R** Core-projected metadata pages while rechecking current scope. **W** restricted export chunks at deterministic R2 keys. Reuse verified chunks on retry and keep only cursors and object references in Workflow checkpoints. Export data can aggregate sensitive metadata and PII. |
| `E94`, `E96`, `E95`, `E9X` | **W** verified R2 manifest, then **W** D1 ready state. If the ready write fails, reverify the manifest and retry the same transition. Download checks current scope over the complete manifest and streams from the private bucket. Failure marks the job terminal and leaves partial output unavailable until cleanup. |

The first export is a bounded logical export of application records. Concurrent changes can appear across pages. A point-in-time backup and restore uses a separate recovery procedure. Workflow history is durable, so keep result data and credentials out of step returns. [Workflow state and retries](https://developers.cloudflare.com/workflows/build/workers-api/)

### F10 · Optional Assistant — SSR UI, Metadata Core, Assistant

```mermaid
flowchart LR
  L00[Check feature, user and provider profile] --> L01[Quota DO admits once per request ID]
  L01 -->|Cap reached or unavailable| L0X[Return quota or unavailable error]
  L01 -->|New admission| L02[Send limited context to approved provider]
  L01 -->|Repeated ID| L04[Return admission status without second call]
  L02 -->|Read tool| L03[Core checks live scope and projects safe fields]
  L03 --> L02
  L02 -->|Answer or failure| L05[Return result and emit redacted outcome]
```

| Step | Data, store, and mutation |
|---|---|
| `L00`, `L01` | **R** D1 feature, provider reference, live user grants and daily cap. **W** the org/day quota DO’s atomic counter and actor/request receipt. Retries use the original UTC window, including after midnight. A duplicate returns status only and cannot start another provider execution. Deny admission if the DO is unavailable. Provider failure still consumes the admission. |
| `L02`, `L03` | **R** deployment-managed provider credential inside Assistant. **R** Core’s allowlisted Registry and Experiments projections per tool call. Treat metadata and provider responses as untrusted input. Tools have no artifact byte access, arbitrary URL fetch, admin actions, or mutations. |
| `L04`, `L05` | Prompts, tool results, and replies are transient in Tenjin. Persist quota state and redacted outcomes. Provider retention and processing are a separate approval for enabling that connection. |

[SQLite-backed Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)

<!-- OBS-v1 -->
## Worker observability acceptance

Carry opaque correlation across the listed boundaries. Inspect automatic capture, exports and retry links with synthetic markers. Treat diagnostic copies as restricted, with sampled records separate from durable audit. See [Tenjin OBS-v1](../observability.md#task-observe).
