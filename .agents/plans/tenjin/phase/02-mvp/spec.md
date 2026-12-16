# MVP specification

Qualify the six required Workers as separate services for one internal organization. Replace seeded identity and storage fixtures with pilot Access, CI grants and scoped bindings. Webhook fault tests use approved controlled receivers. Enabled Assistant uses an approved provider connection. Record any controlled dependency used to inject a failure.

## Invariants

- The UI enforces session and CSRF checks. Gateway preserves the pinned SDK wire contract. Private entrypoints check the scoped grant, and current Core authorization gates signing, replay, export retrieval and tool reads. A denied caller cannot learn counts, suggestions or job contents belonging to another scope.
- Run and Registry writes, version snapshots and recovery receipts survive the faults in the stage plan. Existing signed URLs have bounded lifetimes. Revocation takes effect on a new authorization or renewal. Rich artifacts use the production content-handling policy.
- Signed webhook attempts use their committed key version. Unsigned subscriptions omit the signature. Failed key lookup withholds delivery. A subscriber's late dispatch or DLQ receipt preserves success. Replay requires authorization, a new generation and an audit record.
- A ready export points to a verified manifest and its immutable chunks. Download requires current rights over the whole manifest. Replaying a completed job, a duplicate schedule or a lost readiness write cannot expose partial output.
- Disabled Assistant has no provider dependency. Enabled Assistant rechecks live tool access and retains the original UTC admission on a retry. One timed-out admission cannot trigger a second initial provider dispatch.
- Each enabled service has an operation-specific readiness signal and a redacted health signal with an on-call recipient. A failing optional dependency leaves independent interactive operations available. Essential security audit and recovery evidence remain available with app telemetry off.

**Admission.** M07 requires hosted C-01 through C-08, C-11 and C-09 disabled. M04 records post-pilot operating evidence for Production. Add C-09 enabled when Assistant is deployed. Record unresolved results and recovery fixtures for O01, O02 and O05. O03 uses the resulting capacity and restore evidence to qualify rollback. [Qualification plan](plan.md) · [Operating requirements](../../worker-seams/operations.md) · [Production tasks](../03-production/tasks.md)

The [phase plan](plan.md) defines the temporary resources, evidence handoff and retirement conditions for this stage. A named stage owner records the disposition and unresolved exceptions.

## Worker specifications

[SSR UI](workers/ui.md) · [MLflow Gateway](workers/gateway.md) · [Metadata Core](workers/core.md) · [Artifact Transfer](workers/artifact-transfer.md) · [Webhook Delivery](workers/webhook-delivery.md) · [Export](workers/export.md) · [Assistant](workers/assistant.md)

<!-- OBS-v1 -->
## Worker observability acceptance

For MVP, exercise operational dashboards, owner notification, alert clearing and telemetry loss under the agreed workload. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
