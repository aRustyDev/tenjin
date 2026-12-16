# PoC specification

The first qualification environment is an isolated Gateway, Core, Artifact Transfer, D1 database and managed R2 bucket. Exercise the selected tracking, registration and transfer calls with an unchanged MLflow 3.18.0 client and a scoped credential. UI screens may be fixtures. A webhook fixture records the event format. Export and Assistant execution are deferred.

## Invariants

- Only Core commits metadata and publishes the logical artifact pointer. Gateway authenticates the request before issuing a scoped transfer command. A denied operation leaves metadata and bytes unchanged.
- A reserved multipart generation is invisible to list and download until completion is verified. Interruption and SDK retry can create distinct reservations. Preserve evidence for each ID. Reconciliation may be explicitly invoked in the isolated environment and must use the same guarded Core transition intended for scheduled recovery.
- Managed registration depends on a committed tracking source and a published artifact snapshot. List, download and renewal for a version use its original set of file generations. A later alias move is visible to a fresh alias resolution.
- Discovery failure has an explicit SDK-visible outcome. The candidate accepts direct R2 byte transfer through the advertised presigned path and rejects unsupported proxied bytes. A transport timeout alone cannot prove a successful upload.

**Exit.** P04 closes the scoped C-01, C-03 and C-04 proofs with candidate, SDK and isolated-store observations. Fixture-only features carry no hosted result. [Qualification plan](plan.md) · [Interface definitions](../../worker-seams/contracts.md#mlflow-3180-public-routes) · [Upload recovery](../../worker-seams/recovery.md)

The [phase plan](plan.md) defines the temporary resources, evidence handoff and retirement conditions for this stage. A named stage owner records the disposition and unresolved exceptions.

## Worker specifications

[SSR UI](workers/ui.md) · [MLflow Gateway](workers/gateway.md) · [Metadata Core](workers/core.md) · [Artifact Transfer](workers/artifact-transfer.md) · [Webhook Delivery](workers/webhook-delivery.md) · [Export](workers/export.md) · [Assistant](workers/assistant.md)

<!-- OBS-v1 -->
## Worker observability acceptance

For PoC, capture local operation, denial and recovery evidence. Require deployed telemetry if hosted. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
