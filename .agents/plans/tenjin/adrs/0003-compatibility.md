# Client, UI and search compatibility

**Status** · Proposed

## Decision

Pin stock MLflow Python 3.18.0, adapt the Registry and Experiments UI to SSR, and introduce a separate Tenjin search endpoint.

## Rationale and consequences

Test upstream wire behavior, artifact capability discovery and direct multipart transfers. Retain upstream search syntax on MLflow endpoints. Carry Apache attribution for reused UI. Revisit the SDK pin with a versioned compatibility review.

## Qualification

See [roadmap](../ROADMAP.md) and [seam inventory](../seams/index.md). Existing documents and local SQLite experiments are design evidence only. Hosted claims remain open.
