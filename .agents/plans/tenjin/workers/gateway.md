# MLflow Gateway Worker

**Exposure** · Public SDK endpoint with scoped bearer authentication.

Translate selected MLflow 3.18.0 paths, methods, payloads, discovery responses and errors. Route tracking and registry requests to Core.SDK, artifact control requests to Artifacts.SDKTransfer and authorized webhook operations, including synchronous test, to Webhooks.SDKAdmin. Preserve upstream search grammar and page tokens independently of Tenjin UI search.

Authenticate every request with Metadata Core. Strip untrusted identity headers and forward only a short-lived grant scoped to the target entrypoint, operation and resource. Gateway has no authoritative data, direct storage bindings or signing keys. Credentials and signed URLs are never logged.

Healthy when request handling responds. Ready when Core authentication and the dependencies for the requested operation are available. Fail the affected operation without reporting a successful write when its owner is unavailable.

Use the method catalog for discovery, success fields, pagination, error envelopes and retry classes. Only send the original bearer on the Core.SDK authentication path. Delegate artifact and webhook work with a narrowly scoped grant. A discovery failure can make the client try a byte-proxy route. Reject that request explicitly. For an ambiguous run or version create, propagate the failure without automatically repeating the allocation. Track discovery and per-family errors separately from successful metadata probes.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flows F00–F05 and F07](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Further seam considerations

The public SDK contract stays stable if a conditional relay, artifact, identity or metadata split is selected. Route only to named, scoped private entrypoints and retain the Core authorization and upstream error semantics until a replacement contract is explicitly qualified. A Tracking and Registry split must preserve supported SDK behavior under partial failure. [Further seam criteria](../PLAN.md#further-seam-decisions)

## Phase specifications

[PoC](../phase/00-poc/workers/gateway.md) · [Prototype](../phase/01-prototype/workers/gateway.md) · [MVP](../phase/02-mvp/workers/gateway.md) · [Production](../phase/03-production/workers/gateway.md)
