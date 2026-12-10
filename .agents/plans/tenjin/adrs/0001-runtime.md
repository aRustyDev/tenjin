# Runtime and service boundaries

**Status** · Proposed, revised after the Worker seam analysis.

## Decision

Use public SSR UI and MLflow Gateway Workers. Use private Metadata Core, Artifact Transfer, Webhook Delivery and Export Workers. Deploy the private Assistant Worker when enabled. Core is the sole D1 authority. Use a Queue and DLQ for webhook delivery, Workflows for export and artifact reconciliation, and SQLite DOs for webhook secret versions and the Assistant quota.

## Rationale and consequences

Tracking, Registry, FTS and outbox share atomic D1 writes. Dedicated transfer and delivery Workers confine signing credentials, webhook secrets and outbound privileges. Export and optional Assistant have distinct data access and operating requirements. Service bindings and asynchronous handoffs introduce versioning, latency, recovery and operational costs.

The original three-Worker proposal is preserved as a [historical baseline](../seams/index.md). The [recommended seams](../worker-seams/architecture.md) describe the revised proposal. Revisit splits when measured load, team ownership or security needs justify the additional boundaries.

## Qualification

The topology is proposed and requires hosted SDK, authorization, load, failure, recovery and rollout evidence. See the [acceptance gates](../worker-seams/security.md) and [roadmap](../ROADMAP.md).

## Further decomposition criteria

Keep the proposed Core, Artifact Transfer, Webhook Delivery and Export boundaries until workload, operational ownership or enforceable privilege separation supports a change. Outbox Relay is the first candidate when measured relay backlog, failures or release cadence interfere with Core. Separate artifact Workers are candidates for different bucket custodians or transfer characteristics. Tracking and Registry, derived search, webhook administration, artifact reconciliation, identity policy and export download have additional conditions and remain deferred.

For a selected candidate, preserve the existing owner's invariants and record the evidence, interfaces, storage and writer changes, retry behavior, authorization and revocation model, failure recovery and rollout. Two D1 databases cannot share the original atomic transaction. Any separate Tracking and Registry design must first qualify source pinning and deletion exclusion, ambiguous outcomes, recovery, search and SDK compatibility. A separate search projection must reauthorize results, report freshness and retain an authoritative search path. [Detailed alternatives and flows](../worker-seams/further-seams.md) · [Decision criteria](../PLAN.md#further-seam-decisions)
