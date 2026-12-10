# MVP · SSR UI Worker

Status: proposed. Public via Access when deployed. No business storage bindings.

## Capability

Serve Registry and Experiments, run comparison, search and settings, plus authorized transfer, webhook and export actions.

## Dependencies and interfaces

M01 Access and CI, Core.Browser, Assets and scoped Transfer, Webhooks and Export bindings. Assistant.Ask is conditional.

## Exit evidence

From the Access-authenticated hosted UI, open the report recreated from the T03/T04 recipe through Artifact Transfer. Verify the default action downloads an attachment and record the browser behavior alongside the response disposition. If inline preview is offered, verify an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. M02/M07 also qualify CSRF, C-05 search scope and private SSR HTML and hydration. Registry and Experiments must remain usable during an Export or Assistant outage. [M02 hosted comparisons](../tasks.md#m02-hosted-comparisons)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Before M07, preserve the sanitized report recipe and browser result, revoke staging sessions, replace test destinations and disable test-only controls. Confirm Transfer retires the staged report object. At M04, hand observed pilot journey workload to O01 and record remaining fixture dispositions. [M07 admission](../tasks.md#task-m07) · [M04 post-pilot handoff](../tasks.md#task-m04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/ui.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
