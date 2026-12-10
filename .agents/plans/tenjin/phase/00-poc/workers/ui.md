# PoC · SSR UI Worker

Status: proposed. Public via Access when deployed. No business storage bindings.

## Capability

Local browse fixture is optional. SDK browse and lookup provide the scoped read evidence on isolated bindings.

## Dependencies and interfaces

P01/P05 and representative Core read fixtures. No public UI service is needed for PoC.

## Exit evidence

Record whether the optional local browse fixture was used. Use the isolated SDK readbacks as evidence for scoped C-01/C-03. The first browser check for synthetic HTML report downloads and any inline preview belongs to Prototype T03/T04. [P04 evidence](../tasks.md#task-p04) · [T03 browser check](../../01-prototype/tasks.md#task-t03)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At P04, retain the scoped SDK read results and, if the optional UI fixture was used, its sanitized recipe. Retire the local fixture and synthetic sessions after recording their disposition. [P04 handoff](../tasks.md#task-p04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/ui.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
