> **Historical baseline.** This three-Worker proposal has been superseded by the [recommended Worker seams](../worker-seams/index.md). The inventory and diagrams below preserve the earlier analysis.

# Operation flowcharts

Every chart describes a proposed operation. Solid arrows show the normal path. Failure handling appears alongside each operation in the [inventory](index.md#operations).

## Combined flow

```mermaid
flowchart LR
 User[Browser user] --> UI[SSR UI]
 SDK[MLflow SDK] --> API[API Worker]
 UI --> API
 API --> DB[(D1)]
 API --> Q[Outbox relay / Queue]
 API --> R2[(R2 stores)]
 API --> DO[Quota DO]
 SDK --> R2
 Q --> Jobs[Jobs Worker]
 Jobs --> Hook[Webhook receiver]
 Jobs --> WF[Workflows]
 WF --> API
 WF --> R2
 API --> LLM[Assistant provider]
```

## Experiment and run logging

```mermaid
flowchart LR
 A[SDK request] --> B[Authenticate and authorize] --> C{Validate request}
 C -->|invalid| X[Return upstream error]
 C -->|valid| D[Commit run metadata and FTS in D1] --> E[Return success]
 D -->|failure| F[Rollback and return error]
```

Authorize; validate pinned request; commit run, params, metrics and search index; return result. Reject invalid or unauthorized input before mutation. Failed D1 batch rolls back. Retry identical params and metrics according to upstream behavior.

[Operation record](index.md#op-track)

## Managed artifact upload

```mermaid
flowchart LR
 A[SDK requests multipart upload] --> B[Authorize resource and path] --> C[Create upload and signed URLs]
 C --> D[SDK uploads parts to R2] --> E[Complete upload]
 E -->|verified| F[Record completion and expose artifact]
 E -->|failure| G[Retry, abort or reconcile pending upload]
```

Authorize resource; create multipart upload and signed part URLs; client transfers bytes; complete and record outcome. Abort or reconcile incomplete uploads. Reject paths outside the owning resource. Verify size and integrity before advertising completion.

[Operation record](index.md#op-upload)

## Register model and assign alias

```mermaid
flowchart LR
 A[SDK sends registry mutation] --> B[Authorize and validate source] --> C[Commit version or alias, FTS and outbox]
 C -->|committed| D[Return result] --> E[Relay outbox to queue]
 E -->|failed| F[Retry publication using event ID]
 C -->|failed| G[Rollback and return error]
```

Validate source and actor; atomically allocate version, update metadata, FTS and outbox; return version; relay event. Concurrent requests get unique versions. A failed queue publish leaves a durable outbox row. Retry delivery with stable event ID.

[Operation record](index.md#op-register)

## Resolve and load model

```mermaid
flowchart LR
 A[SDK requests alias or version] --> B[Authorize registry read] --> C[Resolve version and artifact URI] --> D[Authorize object download] --> E[Issue signed URL] --> F[SDK downloads model]
 C -->|missing| X[Return compatible error]
 E -->|expired| G[Reauthorize and renew URL]
```

Resolve version or alias; authorize download; return stable artifact URI; authorize signed object reads. Return upstream-compatible missing or denied response. Expired URLs are renewed through authorization.

[Operation record](index.md#op-load)

## Search and filter

```mermaid
flowchart LR
 A[Browser opens list] --> B[Validate user] --> C[Parse FTS and tag terms]
 C -->|invalid| X[Return parse error]
 C -->|valid| D[Query D1 FTS and tag indexes] --> E[Render page and hydrate]
```

Render SSR list; parse text and tag terms; query FTS and indexed tags; return page and hydrate. Reject malformed query with an actionable error. Use primary for read-after-write consistency.

[Operation record](index.md#op-search)

## Deliver registry webhook

```mermaid
flowchart LR
 A[Jobs receives queue event] --> B[Load authorized endpoint and secret] --> C[Sign and deliver]
 C -->|success| D[Persist delivery result] --> E[Acknowledge queue]
 C -->|failure| F[Persist failure] --> G[Retry or dead-letter] --> H[Admin replay]
```

Relay committed event; sign and deliver; record result; settle queue after durable result. Retry failures using stable IDs; dead-letter and allow admin replay. Duplicate queue messages do not create duplicate state transitions.

[Operation record](index.md#op-webhook)

## Change administrative settings

```mermaid
flowchart LR
 A[Admin edits setting] --> B[Verify identity and admin role] --> C{Validate settings}
 C -->|valid| D[Commit setting and audit] --> E[Return result]
 C -->|invalid| F[Reject request]
```

Validate admin identity and settings; persist secret references and audit change together. Reject unauthorized or invalid updates; do not log secrets. Deploy-time bindings remain operator managed.

[Operation record](index.md#op-settings)

## Admit assistant request

```mermaid
flowchart LR
 A[User request] --> B[Check enabled state and user rights] --> C[Quota DO checks and increments UTC window]
 C -->|allowed| D[Call provider with scoped tools] --> E[Return response]
 C -->|exhausted| F[Deny request]
 D -->|failure| G[Record failed admitted request]
```

Check enabled state and user rights; atomically admit against daily quota; call provider with scoped read-only tools. Deny when cap reached or quota unavailable. Count admitted provider failures and redact secrets.

[Operation record](index.md#op-assistant)

## Export and upload reconciliation

```mermaid
flowchart LR
 A[Schedule or operator request] --> B[Start workflow with stable operation ID] --> C{Work type}
 C -->|export| D[Read records and write R2 export]
 C -->|reconcile| E[Inspect expired multipart state] --> F[Reconcile or abort]
 D --> G[Persist outcome]
 F --> G
 G -->|failure| H[Retry or record failure]
```

Start idempotent workflow; read authorized records or pending uploads; write export or reconcile state. Retry transient steps; record partial outcomes and preserve data until recovery. Clean up only expired, unreferenced uploads.

[Operation record](index.md#op-export)
