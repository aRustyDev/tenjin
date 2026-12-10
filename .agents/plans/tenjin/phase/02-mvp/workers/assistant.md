# MVP · Assistant Worker

Status: proposed. Optional private service with quota DO, disabled by default.

## Capability

Always verify disabled mode. If enabled, allow read-only Registry/Experiments tools with quota and approved provider.

## Dependencies and interfaces

M01, Core.AssistantRead and quota DO. Provider binding and credential are needed only when enabled; enabled M03 also needs T07.

## Exit evidence

M03/M07 pass disabled C-09 with zero provider calls. Enabled mode also proves cap, quota failure, live scope and original receipt. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Before M07 remove staging stub/credentials; retain only approved provider config and applicable quota receipts.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/assistant.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
