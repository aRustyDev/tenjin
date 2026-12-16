# Prototype specification

Verify the named Worker interfaces using isolated identities and stores. Use separate SSR UI, Gateway, Core and Transfer services, an isolated webhook consumer and receiver, and deterministic Export Workflow fixtures. If the optional Assistant track is developed, exercise it with a provider stub.

## Invariants

- A private target verifies audience, action, resource and expiry. Core rechecks live scope at protected transitions. Service jobs use their own fenced claims. Record which identity validations used fixtures. Capture the pinned error and durable effects when a deadline follows a successful write.
- Core commits a source change with the affected FTS index and Registry outbox records. Concurrent creates allocate distinct versions. An ambiguous create response never authorizes a second automatic allocation. Search applies scope before paging, counts or suggestions. Authenticated SSR and hydration remain private.
- A stale claim cannot publish or purge a generation. Completion intent and verified evidence survive a competing abort. A registered version retains every pinned file through updates, renewal and maintenance.
- Dispatch state and delivery outcome advance independently. A delivery ID identifies one event, subscription and replay generation. Persist the result before Queue settlement. Verify that a late publisher or DLQ update cannot replace success.
- Export retries use the original upper bound, cursor, chunk identity and manifest. A missing ready receipt keeps output inaccessible until verification. Tool reads and quota admissions, where exercised, carry the original actor and request identity.

**Exit.** T08 requires the T03 search, T04 transfer, T05 webhook and T06 export records as well as the T01 route comparison and recovery observations. Record upstream data, isolated integration results and fixture outcomes separately. Hosted Access, CI, export retrieval and alert routing are MVP gates. [Qualification plan](plan.md) · [Task register](tasks.md) · [Recovery contracts](../../worker-seams/recovery.md)

The [phase plan](plan.md) defines the temporary resources, evidence handoff and retirement conditions for this stage. A named stage owner records the disposition and unresolved exceptions.

## Worker specifications

[SSR UI](workers/ui.md) · [MLflow Gateway](workers/gateway.md) · [Metadata Core](workers/core.md) · [Artifact Transfer](workers/artifact-transfer.md) · [Webhook Delivery](workers/webhook-delivery.md) · [Export](workers/export.md) · [Assistant](workers/assistant.md)

<!-- OBS-v1 -->
## Worker observability acceptance

For Prototype, verify the active Worker and binding paths on an isolated deployment before exit. Keep non-serving fixtures explicitly scoped. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
