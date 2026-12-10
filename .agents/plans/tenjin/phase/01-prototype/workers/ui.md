# Prototype · SSR UI Worker

Status: proposed. Public via Access when deployed. No business storage bindings.

## Capability

Render one SSR search slice with immediate FTS/tag results, scoped counts, cursors and private hydration.

## Dependencies and interfaces

T02 Core.Browser, identity fixtures and Assets. T03/T08 qualify UI independently of optional panels.

## Exit evidence

Under an isolated identity, verify C-05 scope before paging, counts and suggestions. CSRF rejection must leave state intact. For T03, open the same synthetic HTML report that Transfer uses in T04. Verify the default action downloads an attachment. If the UI offers an inline preview, inspect the browser origin and cookies or the sandbox settings. The preview must use an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. Record the browser result alongside Transfer's response disposition. [T03 browser check](../tasks.md#task-t03) · [T04 transfer check](../tasks.md#task-t04)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At T08, preserve the report recipe, observed browser behavior and any unresolved differences for M02. Retire isolated test identities and UI fixture assets after evidence capture. Artifact Transfer retires the shared report object. [T08 handoff](../tasks.md#task-t08)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/ui.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
