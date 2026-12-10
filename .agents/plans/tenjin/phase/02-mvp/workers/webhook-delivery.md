# MVP · Webhook Delivery Worker

Status: proposed. Private Queue consumer, restricted administration and secret-vault DO.

## Capability

Deliver and administer signed and unsigned registry events, retries, DLQ and audited replay.

## Dependencies and interfaces

M01/T05, Core.HookState, HOOK_SECRET_VAULT, Queue/DLQ and approved HTTPS receivers.

## Exit evidence

M05/M07 pass C-07/C-08 including configured-key failure, replay authorization and synchronous pinned result. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Replace staging receivers and secrets before M07; keep delivery receipts and versions needed for active work.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/webhook-delivery.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
