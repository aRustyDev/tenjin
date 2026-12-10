# Prototype feature cut

| Track | Stage behavior | Verification task and environment |
| --- | --- | --- |
| F-01 Tracking | Prove param immutability, metric retries, lifecycle and atomic writes. | T01/T02 · Pinned route comparisons and D1 |
| F-01 Registry | Exercise concurrent versions, alias changes, deleted entities and source protection. | T02/T04 · Concurrent version and reference/purge races |
| F-02 Managed artifacts | Separate buckets, durable intents and recovery across R2 completion and D1 publication. | T04 · Isolated Transfer and reconciler |
| F-02 Storage profiles | Bucket routing and external URI validation using fixtures. | T04 · Isolated buckets and external URI fixtures |
| F-03 UI and search | One scoped SSR/FTS and tag slice with pagination and read-after-write. | T03 · SSR, hydration and cross-user cache checks |
| F-04 Access and settings | Identity propagation, denials and scoped grants with isolated identities. | T02/T08 · Fixture identities and service claims |
| F-05 Webhooks | Commit-before-publish, signed and unsigned test receivers, fan-out and duplicate handling. | T05 · Isolated Queue, DLQ, vault and controlled receivers |
| F-05 Exports | Workflow checkpoint, manifest and partial failure with fixtures. | T06 · Deterministic Workflow pages, chunks and manifest |
| F-06 Assistant | When developed, use a provider stub for quota, repeated request IDs and permission checks. | T07 (conditional) · Quota and a provider stub |
| F-07 Operations | Exercise dependency failure and recovery across Worker boundaries. | T08 · Readiness, durable state and mandatory branch join |

The [canonical matrix](../../FEATURES.md) supplies target and other stage cuts. [Tasks](tasks.md) supply dependencies and evidence.
