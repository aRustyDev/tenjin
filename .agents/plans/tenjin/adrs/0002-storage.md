# Metadata and artifacts

**Status** · Proposed

## Decision

Use one D1 authority and separate R2 buckets for application exports, model bundles and experiment artifacts.

## Rationale and consequences

FTS5 and relational transactions support cross-entity search and invariants. D1 has a 10 GB paid database limit and serialized queries, making metric volume and throughput production gates. Use R2 Standard and Infrequent Access lifecycle. External provider URIs remain references.

## Qualification

See [roadmap](../ROADMAP.md) and [seam inventory](../seams/index.md). Existing documents and local SQLite experiments are design evidence only. Hosted claims remain open.
