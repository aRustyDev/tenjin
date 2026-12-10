# Recommended Worker architecture

[Companion index](index.md) · [Diagram Design views](architecture.html) · [Flows and data](flows.md)

## 1. Recommended architecture and bindings

| Worker | Exposure | Responsibility and direct privileges |
|---|---|---|
| **SSR UI** | Public hostname, behind Cloudflare Access | Serve the Registry, Experiments, search, and settings UI. Bind to static assets and named private entrypoints. |
| **MLflow Gateway** | Public hostname, scoped bearer authentication | Translate pinned MLflow routes, payloads, and errors. Route metadata calls and artifact control requests. |
| **Metadata Core** | Private | Sole Worker with a D1 binding. Authorizes requests and owns Tracking, Registry, FTS, settings, grants, audit, artifact catalog, outbox, and job state. A scheduled relay publishes committed webhook delivery IDs. |
| **Artifact Transfer** | Private | Owns model-weight and experiment-artifact R2 bindings and bucket-scoped signing keys. Creates and completes multipart uploads, signs exact-object transfers, and hosts the Artifact Reconcile Workflow. |
| **Webhook Delivery** | Private | Consumes the delivery Queue and DLQ. Claims and records attempts through Core. Owns the webhook secret vault and outbound HTTPS to approved receivers. Handles the SDK’s synchronous webhook test through a separate entrypoint. |
| **Export** | Private | Hosts the Export Workflow, reads authorized pages through Core, writes to the application exports R2 bucket, and streams authorized downloads. |
| **Assistant** | Private, optional | Owns the provider credential and quota DO binding. Calls approved LLM connections and uses a restricted Core read entrypoint for Registry and Experiments. |

### Binding and trigger inventory

Binding names refer to the proposed [v1 interface catalog](contracts.md#named-interfaces-and-infrastructure). Hosted wiring and behavior remain qualification gates.

| Caller or trigger | Binding or trigger | Destination and permitted purpose |
| --- | --- | --- |
| SSR UI | ASSETS, Core.Browser | Static assets and authorized browser metadata operations. |
| SSR UI | Artifacts.BrowserTransfer, Webhooks.BrowserAdmin | Browser-authorized artifact transfer and administrative webhook operations. |
| SSR UI | Export.Download, Assistant.Ask | Authorized export streaming and optional Assistant requests. |
| MLflow Gateway | Core.SDK, Artifacts.SDKTransfer, Webhooks.SDKAdmin | Pinned SDK metadata, artifact and privileged webhook interfaces. |
| Metadata Core | META_DB, HOOK_QUEUE, Cron | Sole D1 binding. Cron relays committed delivery IDs to the Queue. |
| Artifact Transfer | Core.ArtifactState, MODEL_WEIGHTS, RUN_ARTIFACTS | Scoped catalog transitions and model and experiment object operations. |
| Artifact Transfer | RECONCILE_WF, Cron | Start Artifact Reconcile Workflow and execute recovery using its host Worker's bindings. |
| Webhook Delivery | Core.HookState, HOOK_SECRET_VAULT | Scoped delivery claims and outcomes. Webhook-scoped SQLite DO holds encrypted secret versions. |
| Webhook Delivery | Webhook Queue and DLQ consumer triggers | Receive delivery IDs and record durable outcomes before settlement. |
| Export | Core.ExportState, Core.ExportRead, APP_EXPORTS | Scoped job changes, bounded export reads, and export-bucket writes and downloads. |
| Export | EXPORT_WF, Cron | Start Export Workflow and execute export steps using its host Worker's bindings. |
| Assistant | Core.AssistantRead, DAILY_ORG_QUOTA | User-authorized read projections and atomic org daily admission through SQLite DO. |

The Workflow boxes in the diagrams represent durable instances hosted by the indicated Worker. Outbound HTTPS and direct client-to-R2 S3 requests are network interactions, rather than Worker service bindings.

The shaded zones in the Diagram Design views distinguish public routes from private services and managed resources. The consolidated topology below labels the binding on each crossing. A Queue consumer is configured as a trigger. Each Workflow runs in the indicated host Worker and uses that Worker’s bindings. [Cloudflare service bindings and named entrypoints](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/) · [Queue producers and consumers](https://developers.cloudflare.com/queues/configuration/configure-queues/) · [Workflow entrypoints](https://developers.cloudflare.com/workflows/build/workers-api/)

```mermaid
%%{init: {"theme":"base","themeVariables":{"background":"#f5f5f5","primaryColor":"#fafafa","primaryTextColor":"#2d3142","primaryBorderColor":"#bfc0c0","lineColor":"#4f5d75","clusterBkg":"#efeff0","clusterBorder":"#bfc0c0"},"flowchart":{"curve":"stepAfter"}}}%%
flowchart LR
  B[Browser]
  S[Stock MLflow SDK]
  WR[Approved webhook receiver]
  LP[Approved LLM provider]
  EP[External S3, Azure or Hugging Face]

  subgraph PUB["Public routes · authenticated"]
    UI[SSR UI Worker]
    GW[MLflow Gateway Worker]
    AS[Workers Static Assets]
  end

  subgraph PRIV["Private · no public routes"]
    C[Metadata Core Worker]
    A[Artifact Transfer Worker]
    H[Webhook Delivery Worker]
    X[Export Worker]
    L[Assistant Worker · optional]

    DB[(D1 metadata and FTS)]
    R2M[(R2 model weights)]
    R2A[(R2 experiment artifacts)]
    R2E[(R2 application exports)]
    Q[Webhook Queue]
    DLQ[Webhook DLQ]
    AR[Artifact Reconcile Workflow]
    EX[Export Workflow]
    V[(SQLite DO · webhook vault)]
    QT[(SQLite DO · org quota)]
  end

  B -->|Access-protected HTTPS| UI
  S -->|MLflow HTTPS and bearer| GW
  UI -->|ASSETS| AS
  UI -->|Core.Browser| C
  GW -->|Core.SDK| C
  UI -->|Artifacts.BrowserTransfer| A
  GW -->|Artifacts.SDKTransfer| A
  GW -->|Webhooks.SDKAdmin| H
  UI -->|Webhooks.BrowserAdmin| H
  UI -->|Export.Download| X
  UI -->|Assistant.Ask| L

  C -->|META_DB| DB
  A -->|Core.ArtifactState| C
  H -->|Core.HookState| C
  X -->|Core.ExportState and ExportRead| C
  L -->|Core.AssistantRead| C

  A -->|MODEL_WEIGHTS| R2M
  A -->|RUN_ARTIFACTS| R2A
  S -->|Presigned S3 parts and GET| R2M
  S -->|Presigned S3 parts and GET| R2A
  B -->|Presigned file GET| R2M
  B -->|Presigned file GET| R2A
  S -->|Caller credentials and tooling| EP

  C -.->|HOOK_QUEUE producer| Q
  Q -.->|Consumer trigger| H
  Q -.->|Retries exhausted| DLQ
  DLQ -.->|Consumer trigger| H
  H -->|HOOK_SECRET_VAULT| V
  H -->|Approved HTTPS, optional signature| WR

  A -.->|Cron uses RECONCILE_WF| AR
  X -.->|Cron uses EXPORT_WF| EX
  X -->|APP_EXPORTS, including Workflow writes| R2E
  L -->|DAILY_ORG_QUOTA| QT
  L -->|Approved provider HTTPS| LP

  classDef focus fill:#faede7,stroke:#eb6c36,stroke-width:2px;
  classDef store fill:#e9edf3,stroke:#7a8399;
  class C focus;
  class DB,R2M,R2A,R2E,V,QT store;
```

**Why draw the boundaries here?** D1 can commit related writes in one atomic batch. Keep run metadata and latest metrics, version allocation and alias changes, managed artifact references, FTS, and the Registry outbox inside that boundary. Use named entrypoints and internal modules to give these capabilities distinct contracts. Split Tracking from Registry only if measured write contention or distinct ownership warrants a second database. That split would need an explicit protocol for sealing and retaining artifact references and a search projection with visible freshness guarantees. Similarly, keep the outbox relay inside Core until its backlog or release needs justify a separate Worker. Split model weights from run artifacts at the Worker level if they need different custodians or release privileges. They already have separate buckets and credentials. [D1 atomic batches](https://developers.cloudflare.com/d1/worker-api/d1-database/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
