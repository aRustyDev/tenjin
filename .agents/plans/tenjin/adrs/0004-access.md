# Identity, settings and assistant

**Status** · Proposed

## Decision

Use Access for browsers, scoped bearer credentials for CI, admin-managed settings and an optional read-only assistant.

## Rationale and consequences

Validate identities at public ingress and authorize operations in private Metadata Core. Pass short-lived, audience- and operation-scoped grants to private services. Store only provider secret references in settings. Enforce a daily org request cap with a Durable Object. Hard spend limits and upstream gateway APIs remain future scope.

## Qualification

See [roadmap](../ROADMAP.md) and [seam inventory](../seams/index.md). Existing documents and local SQLite experiments are design evidence only. Hosted claims remain open.
