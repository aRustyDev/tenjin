# Production · Export Worker

Status: proposed. Private export Workflow host with application exports R2 binding.

## Capability

Qualify concurrent exports, retention and recovery against independently restored stores.

## Dependencies and interfaces

M04 manifests, O01–O04, Core state, R2 and Workflow instances.

## Exit evidence

C-11 proves logical retrieval and C-10 proves same-job restore and rollback; mismatched or revoked output stays unavailable. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Drain/quarantine old Workflow instances before reader retirement; preserve manifests and chunks through recovery window.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/export.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
