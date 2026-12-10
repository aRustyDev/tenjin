# Further Worker seam assessment

Status: proposed analysis, 8 December 2026. The [current proposed architecture](architecture.md) remains the recommendation until its hosted acceptance checks provide evidence for a further split. The [full product flowchart and eleven per-flow charts](flows.md) trace the current architecture, with step-level data sources, writes, sensitivities and failures. The [architecture diagrams](architecture.html) show the recommended public and private Workers and their principal bindings. The complete binding topology appears in [architecture.md](architecture.md).

The target is greenfield, so none of these alternatives is an observed deployment or a measured bottleneck. Workers in the options below are private, have only the listed bindings and expose scoped named entrypoints. Queue-triggered and Workflow-hosting Workers have no public URL. Named service entrypoints permit narrowly scoped interfaces without requiring another deployment. [Cloudflare service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)

## Decision table

| Candidate | Value and reason to consider it | Cost or invariant | Recommendation and trigger |
| --- | --- | --- | --- |
| **Outbox Relay** from Metadata Core | Independent release, queue scaling and restricted relay permissions. | Adds Core RPC availability to delivery. Core must remain the only D1 writer and retain leasing and dispatch authority. | First candidate if measured outbox backlog, relay failures or release cadence interfere with Core. |
| **Model Transfer** and **Experiment Artifact Transfer** from Artifact Transfer | Separate bucket credentials, file traffic and custody. Each Worker binds only its bucket and signs only its authorized resource class. | Two operational units and potentially duplicated transfer logic. Core still owns generation, reference and purge state. | Consider when bucket custodians or credential policies differ, or transfer load needs separate treatment. |
| **Tracking** and **Registry** from Core | Independent metadata capacity, ownership and releases. | Cross-store commits cannot atomically preserve model source references, alias state, search and outbox as one D1 transaction. Deletion and recovery need a real ownership protocol. | Defer until write throughput, data volume or ownership evidence warrants a second D1 authority and a qualified cross-store protocol. |
| **Search Projection** from Core | Dedicated query scaling and independent search indexing. | Event delivery is at least once. Search becomes eventually consistent, and a stale authorization projection can disclose data unless results are reauthorized by Core. | Defer until measured search load warrants it. Retain an authoritative read path and expose projection freshness. |
| **Webhook Admin and Secret Vault** from delivery | Separate operators who change destinations and secrets from delivery execution. | Secret staging, config commit and cleanup already span stores. Another service and RPC require explicit secret-version lifetime and ownership. | Defer until a separate administrative owner or restricted deployment privilege requires it. |
| **Artifact Reconciler** from transfer | Keep deletion and recovery credentials off interactive signing Worker and run maintenance independently. | Reconciler and transfer can race. All changes must use Core claims and exact generation IDs. Separate bindings cannot grant finer permissions than the platform and credential configuration actually enforce. | Consider when operational ownership or achievable credential separation justifies it. |
| **Identity Policy** from Core | Independent issuer or credential management. | Authorization checks and business writes can race with revocation. Cached claims need explicit expiry and invalidation. | Defer while one organization and shared D1 authorization meet needs. |
| **Export Download** from export generation | Reduce read access held by the Workflow host and separate interactive traffic. | Additional binding and coordination around completed manifest visibility. | Defer until export throughput or a distinct read-only custodian provides evidence. |

## Merged map of further candidates

This is an overlay on the [full existing flow map](flows.md#2-full-flowchart-map). Dotted paths are alternative designs. The source of truth remains Core unless an option explicitly moves authority. It does not imply that all candidates deploy together.

```mermaid
flowchart TB
 B[Browser] --> UI[Public SSR UI]
 SDK[SDK] --> GW[Public MLflow Gateway]
 UI --> CORE[Private Metadata Core]
 GW --> CORE
 CORE --> D1[(D1 metadata, FTS, outbox)]
 UI -->|BrowserTransfer| TRANSFER[Private Artifact Transfer]
 GW -->|SDKTransfer| TRANSFER
 TRANSFER -->|Core.ArtifactState| CORE
 TRANSFER --> M[(R2 model weights)]
 TRANSFER --> A[(R2 run artifacts)]
 RELAY[Candidate Outbox Relay] -.->|restricted Core relay calls| CORE
 CORE -->|baseline publisher| Q[Webhook Queue]
 RELAY -.->|publish delivery ID| Q
 Q -->|consumer trigger| HOOK[Private Webhook Delivery]
 HOOK -->|Core.HookState| CORE
 HOOK --> VAULT[(Webhook secret DO)]
 HOOK --> DEST[Approved receiver]
 CORE -.->|proposed change feed| PROJ[Candidate Search Projection]
 PROJ -.-> IDX[(Derived search D1)]
 UI -.->|optional query| PROJ
 PROJ -.->|reauthorize candidates| CORE
 UI -.->|optional model transfer| MT[Candidate Model Transfer]
 UI -.->|optional artifact transfer| AT[Candidate Experiment Transfer]
 GW -.-> MT
 GW -.-> AT
 MT -.-> M
 AT -.-> A
 MT -.-> CORE
 AT -.-> CORE
 UI -->|Export.Download| EXP[Private Export]
 EXP -->|Core.ExportState and Core.ExportRead| CORE
 EXP --> WF[Export Workflow]
 EXP -->|APP_EXPORTS used by hosted steps| EX[(R2 exports)]
 UI --> ASST[Optional private Assistant]
 ASST --> QUOTA[(Quota DO)]
 ASST --> CORE
```

## Candidate 1 · Outbox relay

The Worker publishes only opaque delivery IDs. Core keeps the transaction that creates the Registry event and holds all leases and dispatch records.

```mermaid
flowchart LR
 R1[Registry mutation] --> R2[Core commits model and outbox in D1]
 R2 --> R3[Cron invokes Relay]
 R3 --> R4[Relay asks Core to lease delivery IDs]
 R4 --> R5[Relay publishes ID to Queue]
 R5 -->|confirmed| R6[Core marks dispatched]
 R5 -->|uncertain or failed| R7[Lease expires and retry]
 R5 -->|broker delivery| R8[Webhook consumer claims and records outcome]
 R7 --> R4
 R8 --> R9[Ack after durable outcome]
```

| Step | Read, write and scope | Sensitivity and failure |
| --- | --- | --- |
| R1–R2 | Core reads authorization and registry state, then writes version or alias, FTS and outbox in one D1 transaction, scoped to org, model and event. | Registry metadata and tags may be sensitive. Commit failure returns an error. |
| R3–R4 | Relay obtains delivery IDs and lease tokens through a limited Core binding. Core writes the lease in D1. | IDs and tokens are scoped to delivery and ephemeral outside D1. Relay has no D1 binding. |
| R5–R7 | Relay writes an ID and schema version to Queue. Core writes dispatch status after confirmed publication. | Publish uncertainty can duplicate the message. Lease expiry and stable IDs allow retry. |
| R8–R9 | Webhook Delivery obtains the event through Core and uses the vault for signed subscriptions, writes attempt status through Core, then settles the Queue. | Payload and secret are sensitive. Receivers can see duplicate POSTs. [Queue delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) |

## Candidate 2 · Split managed transfer by bucket

```mermaid
flowchart LR
 T1[Authorized upload or download] --> T2[Core validates resource class and grant]
 T2 -->|model| T3[Model Transfer uses model bucket and key]
 T2 -->|experiment artifact| T4[Experiment Transfer uses artifact bucket and key]
 T3 --> T5[Core reserves generation or resolves object]
 T4 --> T5
 T5 --> T6[Worker signs exact operation]
 T6 --> T7[Client transfers directly to R2]
 T7 -->|completion| T8[Core claims completion, Worker verifies and publishes]
 T7 -->|uncertain| T9[Reconcile only the claimed bucket and generation]
```

| Step | Read, write and scope | Sensitivity and failure |
| --- | --- | --- |
| T1–T2 | Core reads actor grants and resource class from D1. The request grant binds issuer, org, actor, resource, operation, expiry and target audience. | Bearers and grants are ephemeral. Recheck authorization at completion. |
| T3–T5 | Each Worker reads only its own bucket signing credential. Core writes reservation or reads an authorized immutable generation in D1. | Signing credentials are high-value. A bucket split helps only if deployed bindings and key scopes actually enforce it. |
| T6–T7 | Signatures are issued in memory. The client writes multipart data or reads the object in the selected R2 bucket. | URLs are temporary bearer capabilities. Weights and artifacts can contain proprietary data or PII. |
| T8–T9 | Core writes completion intent and catalog state. The selected Worker completes or inspects its R2 object. | D1 and R2 are not atomic. Preserve uncertain completion for reconciliation and prevent purge of referenced generations. |

## Candidate 3 · Tracking and Registry as separate authorities

This candidate needs a source-retention contract before claiming the same safety as the current design. Treat availability and deletion semantics as qualification questions, including how the unchanged MLflow SDK represents a failed registration. A sequence of calls is not a distributed transaction.

```mermaid
flowchart LR
 S1[SDK requests registration] --> S2[Registry asks Tracking to pin source generation]
 S2 -->|pin durable| S3[Registry commits version and event in Registry D1]
 S2 -->|unavailable or invalid| S7[Return compatible error]
 S3 -->|commit| S4[Return version and relay event]
 S3 -->|failed or uncertain| S5[Reconcile registration and pin by operation ID]
 S5 -->|version exists| S4
 S5 -->|no version and no active attempt| S6[Release pin through Tracking]
 S5 -->|uncertain| S5
 S8[Delete source requested] --> S9[Tracking checks pins before purge]
 S9 -->|referenced| S10[Block purge]
 S9 -->|no pins or active reservations| S11[Claim purge and delete generation]
```

| Step | Read, write and scope | Sensitivity and failure |
| --- | --- | --- |
| S1–S2 | Tracking reads actor rights and source generation, then atomically writes a durable pin under org, source and registration operation ID in Tracking D1. | Source identifiers and URIs can be sensitive. Pin blocks deletion before Registry mutation. |
| S3–S4 | Registry writes model version, source pin ID, alias, index and Registry outbox in its own D1. Registry responds after commit. | Registry and tracking databases cannot share a D1 batch. A timeout is ambiguous until reconciled. |
| S5–S6 | A private reconciliation Workflow asks both owners for durable operation state. Tracking releases a pin only with evidence that no committed or active registration can reference it. | Retain uncertain pins, use bounded retries and flag unresolved work. A duplicate operation ID must resolve to the same outcome. |
| S8–S11 | Tracking checks pins and atomically claims deletion in its D1 before the authorized artifact Worker deletes the exact R2 generation. | Deny new pins after a purge claim. Deletion completion and R2 state still require recovery. |

Authorization, query semantics, export consistency and full-text search across the two stores also need specified behavior. This proposal is not qualified for production until concurrency, timeout and recovery tests prove the invariants. [D1 atomic batch](https://developers.cloudflare.com/d1/worker-api/d1-database/)

## Candidate 4 · Search projection

```mermaid
flowchart LR
 P1[Core commits source, FTS and change outbox] --> P2[Relay publishes change ID]
 P2 --> P3[Projection consumer loads current source through Core]
 P3 --> P4[Upsert derived D1 index with source revision]
 P4 --> P5[Ack Queue]
 P6[UI query] --> P7[Projection returns candidate IDs]
 P7 --> P8[Core reauthorizes and returns allowed projections]
 P8 --> P9[Return page with freshness]
 P3 -->|source unavailable| P10[Retry or DLQ]
 P4 -->|failure| P10
 P9 -->|freshness inadequate| P11[Use Core primary search]
```

| Step | Read, write and scope | Sensitivity and failure |
| --- | --- | --- |
| P1–P5 | Core commits source and an index-change outbox together. Relay publishes an opaque ID. Projection reads current source through a restricted Core entrypoint, updates its derived D1 rows with source revisions, then acknowledges. | Derived text and tags remain sensitive. Duplicate or out-of-order events cannot replace a newer revision with an older one. Queue failures retry and reach a DLQ. |
| P6–P11 | The query is scoped to user and org. Projection returns candidate IDs only. Core checks live authorization and hydrates fields. Pagination must not reveal unauthorized counts or suggestions. | Search terms are transient and may contain PII. If lag violates the requested freshness, use Core primary search. Rebuild from Core after index loss. |

## Security and qualification for additional seams

For each split, document the named binding's caller, audience, actions, resource class, stable operation ID and error contract. Private Workers disable public routes and version URLs. Propagate a short-lived grant and recheck live scope before sensitive writes, signing, delivery, deletion and export. Only the current data owner writes its authoritative state. Avoid raw credentials, signed URLs, prompt content, artifact bytes and unrestricted payloads in Queue messages, Workflow checkpoints and logs.

Before promoting a candidate, measure the specific load, ownership or privilege constraint it addresses. Exercise caller and dependency outage, timeout after commit, duplicated and reordered delivery, revocation, race between reference creation and deletion, replay, mixed-version release and restoration. Compare the resulting authorization, consistency, latency, operational burden and recovery evidence against the existing design. The further options are unimplemented and unverified.
