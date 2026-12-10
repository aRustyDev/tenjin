# Prototype · Webhook Delivery Worker

Status: proposed. Private Queue consumer, restricted administration and secret-vault DO.

## Capability

Exercise per-subscriber delivery, synchronous test, optional signing and settlement with controlled receivers.

## Dependencies and interfaces

T02 Core.HookState, isolated Queue/DLQ and vault DO where signing is configured, test receivers.

## Exit evidence

T05 proves duplicate handling, two subscribers and late publisher mark preserving success; T08 records recovery. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Revoke receiver and vault test keys and retire Queue/DLQ fixtures after receipts and recipes are retained.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/webhook-delivery.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
