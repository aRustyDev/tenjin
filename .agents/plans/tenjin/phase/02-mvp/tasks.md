# MVP tasks

| ID | Work | Depends on | Acceptance |
| --- | --- | --- | --- |
| <a id="task-m01"></a>M01 | Qualify Access, roles, CI identity and audited settings | T08 | Hosted C-08. Verify audience, CSRF, role, revocation, private exposure and scoped CI using real identities. Audit changes and record the absence of unauthorized side effects. |
| <a id="task-m02"></a>M02 | Qualify tracking, registry, UI and artifact stores | M01 | Hosted C-01–C-06. Compare the selected SDK routes and scoped SSR search. Verify alias-pinned renewal, denial after revocation and live-source purge protection. Repeat the Prototype lineage, report download and interrupted completion cases below on hosted bindings. |
| <a id="task-m05"></a>M05 | Qualify webhook configuration and delivery | M01,T05 | Hosted C-07/C-08. Verify both signing modes for test and delivery, fan-out, rotation, unreadable-key suppression, late dispatch and DLQ receipts, retry and authorized replay. |
| <a id="task-m06"></a>M06 | Qualify bounded logical export | M01,T06 | Hosted C-11. Recover the same job from its verified manifest after losing the ready write. Reject partial and revoked downloads and return completed output to an authorized admin. |
| <a id="task-m03"></a>M03 | Qualify Assistant disabled mode and enabled mode when deployed | M01 (always), T07 (enabled only) | Always pass C-09 disabled without provider credentials. If enabled, verify current tool rights, cap and DO failure, and one charge and initial dispatch after timeout across UTC midnight. |
| <a id="task-m07"></a>M07 | Admit pilot after hosted qualification | M02,M05,M06,M03 | Record C-01–C-08, C-11, C-09 disabled on every candidate and C-09 enabled when deployed, alert recipients and redaction evidence. Replace or revoke staging credentials and destinations. Verify pilot bindings exclude test-only fault controls and reconciliation triggers. Retain sanitized expectations and retire staged report objects and lineage records. |
| <a id="task-m04"></a>M04 | Review pilot and hand off operational evidence | M07 | After pilot operation, hand O01 the observed workload mix, O02 the redacted fault receipts and protected restore/rollback fixtures, and O05 the generation and credential-version references needed for rotation and lifecycle. Record open exceptions and which remaining pilot fixtures were retired or retained for recovery. |

## M02 hosted comparisons

- **Lineage.** Recreate the T01/T02 dataset input, source run, logged model and Registry version through the stock SDK. Compare the relationships returned on readback with the sanitized expectations, allowing for the IDs allocated in the hosted environment.
- **Report download.** Open the same synthetic HTML report from the authorized UI through Artifact Transfer. Verify the default response downloads as an attachment. If the UI offers inline preview, repeat the browser isolation check from T03/T04. Retain the recipe and observed disposition.
- **Upload recovery.** Repeat T04's R2 completion, lost D1 publication and SDK abort. Let the hosted reconciliation Workflow process the original attempt. Compare the final catalog state, publication count and object digest with the isolated result. Retain the redacted receipt and recipe before retiring any test-only trigger.

All tasks are proposed. Cross-phase IDs refer to earlier [phase task registers](../../ROADMAP.md). Record candidate, environment and evidence before marking a task passed. [Phase plan](plan.md)

Use the [named interfaces](../../worker-seams/contracts.md#named-interfaces-and-infrastructure) and [fault scenarios](../../worker-seams/operations.md#fault-scenarios-for-the-acceptance-record) for hosted evidence. M04 hands its results to the [production task register](../03-production/tasks.md).

<!-- OBS-v1 -->
## Worker observability acceptance

For MVP, exercise operational dashboards, owner notification, alert clearing and telemetry loss under the agreed workload. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
