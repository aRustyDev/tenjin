# Production · Webhook Delivery Worker

Status: proposed. Private Queue consumer, restricted administration and secret-vault DO.

## Capability

Qualify fan-out, rotation, retry drain and mixed-version settlement through restore.

## Dependencies and interfaces

M04 receipts, O01–O05, Core.HookState, Queue/DLQ, vault and approved receivers.

## Exit evidence

Record per-subscriber IDs and terminal results, hold uncertain POSTs for audited disposition and confirm both signing modes. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Drain or quarantine in-flight messages before retiring consumers; retain vault versions and keys for replay/recovery.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/webhook-delivery.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
