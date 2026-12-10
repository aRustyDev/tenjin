# Webhook Delivery Worker

**Exposure** · Private Queue and DLQ consumers and restricted administrative service entrypoints.

Consume delivery IDs, claim attempts through Core.HookState, recheck the approved endpoint and configuration revision, and, when signing is configured, retrieve the required secret version from a webhook-scoped SQLite Durable Object. The DO holds encrypted webhook secrets under a deployment-managed wrapping key. Send supported Registry events to approved HTTPS receivers. Enforce the destination policy for every send and disallow redirects.

Persist the attempt outcome through Core before acknowledging or requesting retry. DLQ processing records exhausted work without overwriting success. Stable delivery IDs and claims deduplicate internal state. A receiver can observe duplicate POSTs when a send succeeds but the outcome is not committed.

Provide a restricted synchronous test entrypoint for the pinned MLflow test response. Secret creation stages an encrypted version, then Core commits its reference and audit. Reclaim unreferenced staged versions after checking for references. Replay is an audited Core operation. Avoid logging payloads, secrets, signatures and receiver response bodies.

Healthy when consumer heartbeat and request handling progress. Ready when Queue delivery, Core and the keys required by the subscription are usable. Pause or retry when dependencies fail.

Allocate receiver-visible identity per event, subscription and replay generation. Keep this delivery ID on every automatic retry. A late relay mark, expired attempt holder or DLQ receipt cannot overwrite a terminal success. A replay command is authorized, audited and deduplicated before creating a new generation. Recheck the live approved destination and subscription revision before each send.

Use MLflow's optional signing semantics on both real and synchronous test sends. Unsigned subscriptions send the delivery ID and timestamp without a signature header. If a configured secret version is inaccessible, retain the attempt for retry. Rotate using staged versions and retain the keys needed for active references and recovery. Return the pinned test result, including its permitted receiver fields, only to the authorized caller. A timeout on the test is ambiguous and does not trigger automatic replay.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flows F07–F08](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Further seam candidates

An Outbox Relay may be extracted when measured backlog, relay failures or release cadence affect Core. Core continues to own outbox leases and dispatch state. This Worker consumes stable delivery IDs and records outcomes before settlement regardless of the publisher. Duplicate external POSTs remain possible.

Separate Webhook Admin and Secret Vault only when administrative ownership or deployment privileges require it. Specify who can stage and read each secret version, how D1 references commit, how rotation and in-flight delivery work, and how unreferenced versions are reclaimed after uncertain failures. Preserve the synchronous MLflow webhook test contract and outbound destination checks. [Further seam criteria](../PLAN.md#further-seam-decisions)

## Phase specifications

[PoC](../phase/00-poc/workers/webhook-delivery.md) · [Prototype](../phase/01-prototype/workers/webhook-delivery.md) · [MVP](../phase/02-mvp/workers/webhook-delivery.md) · [Production](../phase/03-production/workers/webhook-delivery.md)
