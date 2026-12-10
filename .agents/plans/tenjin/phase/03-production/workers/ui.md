# Production · SSR UI Worker

Status: proposed. Public via Access when deployed. No business storage bindings.

## Capability

Qualify authenticated journeys and availability across restore and rollback.

## Dependencies and interfaces

Carry the M04 authenticated journey workload, access cases and M02 browser observations into rehearsal. Recreate the synthetic HTML report from its sanitized recipe and publish it through Transfer before choosing the D1 recovery point. Record its authorized generation and expected browser disposition. [M02 hosted comparisons](../../02-mvp/tasks.md#m02-hosted-comparisons) · [M04 handoff](../../02-mvp/tasks.md#task-m04)

## Exit evidence

**O01 capacity.** Measure latency and errors for authenticated Registry and Experiments journeys at the pilot mix. Both views must remain usable during an Export or Assistant outage. [UI qualification](../plan.md#ssr-ui)

**O02 restore.** Revalidate sessions and current permissions against Core. Check HTML, hydration, counts and suggestions for two differently scoped users. Once signing and downloads reopen for the verified report generation, open it from the authorized UI. Compare the browser's default attachment download with Transfer's actual response disposition. A revoked user must be denied a fresh URL. If inline preview is offered, verify an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. [O02 restore](../tasks.md#task-o02)

**O03 rollback.** Keep an authenticated page open before reversal. After rollback, load its original fingerprinted assets and exercise its report download, then repeat from a newly rendered page. Both must preserve the M02 attachment behavior and the same isolation for any offered preview. Record each browser result alongside Transfer's response disposition. Verify scoped hydration, cache isolation and CSRF rejection across the version pair. [O03 rollback](../tasks.md#task-o03)

Retain separate O02 and O03 results for O04, which follows O03 and O05. Identify the named candidate and environment, M04 source case, recovery point or version pair, expected and observed results, redacted evidence, owner and gate disposition. For O02, compare the measured loss at the authoritative dependencies and the time until the authorized browser journey succeeds with the approved objectives. A missing result, failed invariant or missed objective keeps the affected gate open. [C-10 evidence record](../tasks.md#c-10-evidence-record)

## Temporary components and retirement

After O04 records the decision and retains the browser evidence, revoke rehearsal sessions and retire disposable identities and destinations. Coordinate report retirement with Transfer. Keep original fingerprinted assets while open pages or supported rollback readers can still request them. Record the reason and owner for each retained fixture. [O04 release and retirement](../plan.md#release-decision-and-retirement)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/ui.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
