# Metadata Core Worker

**Exposure** · Private service binding and scheduled outbox relay.

Core is the sole Worker bound to D1 and the authoritative writer for experiments, runs, metrics, lineage, logged and registered models, versions, aliases, tags, FTS, grants, settings, audit, artifact catalog, outbox, delivery attempts and export jobs. Authorize resource and actor on each operation. Provide named entrypoints Core.Browser, Core.SDK, Core.ArtifactState, Core.HookState, Core.ExportState, Core.ExportRead and Core.AssistantRead with limited operations.

Commit related metadata, index changes and supported Registry outbox entries atomically. Allocate versions and update aliases under concurrency. Track upload intents, generation references and purge claims so recovery and deletion cannot invalidate live references. Use primary reads where read-after-write is required.

Cron leases committed delivery IDs, publishes them through HOOK_QUEUE and marks dispatch after successful publication. Retain uncertain outcomes for retry. D1 and queue writes do not share a transaction. Queue duplicates use stable delivery IDs.

Healthy when request handling and the relay heartbeat respond. Ready for metadata work when D1 and authorization state are usable. Relay readiness additionally depends on the Queue. On D1 failure reject affected writes, and keep unpublished outbox entries pending.

Verify the original user assertion or CI digest, then issue the grant defined in the interface catalog. Core owns grant signing, verification-key overlap, current-role checks and revocation. Relay, reconciliation and export schedules act on restricted Core methods under service identities with fenced claims. A schedule cannot confer authority on an unrelated user or resource.

Check expected state and perform the guarded write in the same D1 transaction. A stale version, failed authorization or unsuccessful conditional claim must preclude its dependent writes. Allocate versions under a uniqueness constraint. Validate an alias target at commit. Snapshot and pin the managed source tree before a competing purge claim. Commit one delivery per event, hook and replay generation. Keep relay dispatch state independent from delivery outcome. On ambiguous commit, inspect the stable operation receipt when available. Preserve upstream ambiguity for SDK creates without one.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flows F00–F10](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Further seam candidates

The [Outbox Relay candidate](../worker-seams/further-seams.md#candidate-1--outbox-relay) becomes worth evaluating when measured backlog, relay failures or release cadence affect Core. Core must still atomically commit source mutations and outbox entries, lease deliveries and record dispatch through a restricted interface. Publication can be repeated after an uncertain outcome.

Keep Tracking and Registry together until measured D1 throughput, volume or ownership warrants another authority. A proposed split must qualify durable source pins, exclusion between reference creation and purge, ambiguous commit recovery, cross-store search and SDK-compatible results. A separate Search Projection is conditional on measured search load. It owns only derived data, applies revision ordering, reports freshness and relies on Core for live reauthorization and an authoritative search path. Identity Policy is conditional on distinct issuer or credential ownership and requires explicit revocation and authorization-to-write semantics. [Decision criteria](../PLAN.md#further-seam-decisions)

## Phase specifications

[PoC](../phase/00-poc/workers/core.md) · [Prototype](../phase/01-prototype/workers/core.md) · [MVP](../phase/02-mvp/workers/core.md) · [Production](../phase/03-production/workers/core.md)
