# Tenjin implementation roadmap

Status: proposed. Application `app-tenjin`, production target with isolated PoC, Prototype and pilot environments. Owners, dates, numeric targets and hosted results are open. The GitHub tracker has no open or closed issues as of 9 December 2026. Link an issue only after verifying its relationship to the work. [Issue tracker](https://github.com/aRustyDev/tenjin/issues) · [Feature tracks](../FEATURES.md) · [Qualification evidence](../ROADMAP.md#qualification-evidence)

## Feature and Worker map

| Track | Worker specifications |
| --- | --- |
| F-01 Tracking and Registry | [Gateway](../workers/gateway.md#phase-specifications), [Core](../workers/core.md#phase-specifications), [Artifact Transfer](../workers/artifact-transfer.md#phase-specifications) |
| F-02 Managed artifacts and storage | [Artifact Transfer](../workers/artifact-transfer.md#phase-specifications), [Core](../workers/core.md#phase-specifications), [Export](../workers/export.md#phase-specifications) |
| F-03 UI and search | [UI](../workers/ui.md#phase-specifications), [Core](../workers/core.md#phase-specifications) |
| F-04 Access and settings | [UI](../workers/ui.md#phase-specifications), [Gateway](../workers/gateway.md#phase-specifications), [Core](../workers/core.md#phase-specifications) |
| F-05 Webhooks and exports | [Webhook Delivery](../workers/webhook-delivery.md#phase-specifications), [Export](../workers/export.md#phase-specifications), [Core](../workers/core.md#phase-specifications) |
| F-06 Assistant | [Assistant](../workers/assistant.md#phase-specifications), [UI](../workers/ui.md#phase-specifications), [Core](../workers/core.md#phase-specifications) |
| F-07 Operations | All Worker phase specs. [Operating requirements](../worker-seams/operations.md) and [recovery ledger](../worker-seams/recovery.md). |

## Milestones and dependencies

Each local task link opens its acceptance row. Each milestone requires the phase-specific evidence, candidate and binding inventory. The optional Assistant branch is a prerequisite only when enabled.

<a id="mil-poc"></a>
### PoC · C-01, C-03 and C-04 scoped proofs

- [P01 oracle](../phase/00-poc/tasks.md#task-p01) → [P05 scoped identity](../phase/00-poc/tasks.md#task-p05). Then [P02 tracking](../phase/00-poc/tasks.md#task-p02) and [P07 transport](../phase/00-poc/tasks.md#task-p07) can progress in parallel.
- P07 → [P03 multipart](../phase/00-poc/tasks.md#task-p03). P02 and P03 → [P06 registration and load](../phase/00-poc/tasks.md#task-p06) → [P04 evidence and retirement](../phase/00-poc/tasks.md#task-p04).
- Record SDK responses, digests, scoped denial, incomplete upload state and reconciliation. Preserve sanitized fixture recipes before retiring isolated D1/R2 and credentials. [PoC Worker specifications](../phase/00-poc/spec.md#worker-specifications)

<a id="mil-prototype"></a>
### Prototype · contracts and isolated recovery

- P04 → [T01 pinned routes](../phase/01-prototype/tasks.md#task-t01) → [T02 metadata and outbox](../phase/01-prototype/tasks.md#task-t02). T02 fans out to [T03 UI/search](../phase/01-prototype/tasks.md#task-t03), [T04 transfer](../phase/01-prototype/tasks.md#task-t04), [T05 webhooks](../phase/01-prototype/tasks.md#task-t05) and [T06 export](../phase/01-prototype/tasks.md#task-t06). [T07 Assistant](../phase/01-prototype/tasks.md#task-t07) runs when that branch is developed.
- T03–T06 → [T08 integration handoff](../phase/01-prototype/tasks.md#task-t08). Capture selected-route comparisons, scoped SSR, completion/abort recovery, per-subscriber outcomes, verified export manifest and dependency recovery. Retire test identities, receivers, queues and stubs after preserving evidence. [Prototype Worker specifications](../phase/01-prototype/spec.md#worker-specifications)

<a id="mil-mvp"></a>
### MVP · qualification, admission and pilot

- T08 → [M01 hosted identity](../phase/02-mvp/tasks.md#task-m01). M01 feeds [M02 core](../phase/02-mvp/tasks.md#task-m02), [M05 webhooks](../phase/02-mvp/tasks.md#task-m05), [M06 export](../phase/02-mvp/tasks.md#task-m06) and [M03 Assistant modes](../phase/02-mvp/tasks.md#task-m03). M05 also depends on T05, M06 on T06, and enabled M03 on T07.
- M02/M05/M06/M03 → [M07 admission](../phase/02-mvp/tasks.md#task-m07). C-01–C-08, C-11 and disabled C-09 pass on the hosted candidate. Add enabled C-09 only if Assistant is deployed. Record operators, alerts and staging retirement before users enter.
- M07 → [M04 post-pilot handoff](../phase/02-mvp/tasks.md#task-m04). Carry observed workload, fault receipts, recovery fixtures, remaining exceptions and retirement evidence into Production. [MVP Worker specifications](../phase/02-mvp/spec.md#worker-specifications)

<a id="mil-production"></a>
### Production · capability qualification and release

- M04 unlocks [O01 capacity](../phase/03-production/tasks.md#task-o01), [O02 independent-store restore](../phase/03-production/tasks.md#task-o02) and [O05 lifecycle and rotation](../phase/03-production/tasks.md#task-o05) in parallel. O01/O02 → [O03 rollback](../phase/03-production/tasks.md#task-o03). O03/O05 → [O04 release decision](../phase/03-production/tasks.md#task-o04).
- Rerun applicable MVP cases, C-09 disabled and enabled when deployed, and C-10 with approved objectives. C-11 covers bounded logical export; C-10 separately covers restoration. Preserve generation, receipt, key and reader inventories until replay, rollback and recovery no longer need them. Retire rehearsal resources after O04 records evidence and disposition. [Production Worker specifications](../phase/03-production/spec.md#worker-specifications)

## Open decisions and evidence

No stage is complete until its named candidate, actual bindings, fault point, expected and observed client and durable state, evidence location and unresolved exceptions are recorded. Scope, owners, workload targets, RPO/RTO, alert recipients and dates require future assignment. Retain the current Worker grouping unless a further seam satisfies its documented decision criteria. [Further seams](../worker-seams/further-seams.md) · [Handoff register](../ROADMAP.md#development-handoffs-and-temporary-work)

<!-- OBS-v1 -->
## Worker observability acceptance

Require the Observed checkpoint for each working slice before refinement and at each stage exit. Schedule isolated hosted observation at first deployment and by Prototype exit for serving Workers. Keep pilot and release gates separate. See [Tenjin OBS-v1](../observability.md#task-observe).
