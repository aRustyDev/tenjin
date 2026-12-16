# Tenjin · Worker observability

[Roadmap](implementation-roadmap/index.md) · [Work and dependencies](worker-seams/operations.md) · [Signals and flows](worker-seams/flows.md) · [Operating boundaries](worker-seams/security.md) · [Decisions](adrs/README.md) · [Worker scope](ROADMAP.md)

<a id="dec-obs-v1"></a>
## Decision and scope

Keep optional application telemetry off by default. Operational health remains mandatory. Distinguish MLflow experiment metrics from service metrics. P04 reviews scoped receipts. At T02 compare atomic metadata, FTS and outbox commits on retry. T08 joins the selected Prototype paths. Keep T05 and M05 separately gated for the chosen transport, with isolated receivers and no implicit webhook enablement. Preserve T08 → M01 and M07 admission dependencies.

OBS-v1 governs development acceptance. Existing authorization, audit, telemetry custody, rollback and release decisions still apply. Each matrix cell is a task for the owner of the linked work. Assign any open owner before dispatch. It inherits the operation test below, its source task dependencies, the stage checks and the cleanup rules. No cell records a completed test.

<a id="task-observe"></a>
## Worker and stage tasks

Read across a row for the dependent work. After the named operation works, run its check before refinement and attach the result to the stage exit. The linked work identifies the scope to exercise, including when the source task also owns the exit. The observation precedes sign-off and never waits on that sign-off.

**L** local Worker eligible for a local proof. **H** hosted Worker proof required. **E** embedded in the serving host, with a distinct operation and host evidence. **F** synthetic or oracle fixture only. **X** external companion with boundary evidence. **D** deferred, verify absence of the capability and grants. **C** conditional, verify disabled state or apply the full active checks. Use the source task to decide activation. Earlier hosted use always requires hosted proof, including fixtures deployed as Workers. An external or fixture designation never excuses an active serving Worker.

| Role | PoC | Prototype | MVP | Production |
| --- | --- | --- | --- | --- |
| [MLflow Gateway](observability.md#sig-gateway) | <a id="obs-gateway-poc"></a>L · [P05](phase/00-poc/tasks.md#task-p05) | <a id="obs-gateway-prototype"></a>H · [T01](phase/01-prototype/tasks.md#task-t01) | <a id="obs-gateway-mvp"></a>H · [M01](phase/02-mvp/tasks.md#task-m01) | <a id="obs-gateway-production"></a>H · [O01](phase/03-production/tasks.md#task-o01) |
| [Metadata Core](observability.md#sig-core) | <a id="obs-core-poc"></a>L · [P02/P06](phase/00-poc/tasks.md) | <a id="obs-core-prototype"></a>H · [T02](phase/01-prototype/tasks.md#task-t02) | <a id="obs-core-mvp"></a>H · [M02](phase/02-mvp/tasks.md#task-m02) | <a id="obs-core-production"></a>H · [O02](phase/03-production/tasks.md#task-o02) |
| [Artifact Transfer](observability.md#sig-transfer) | <a id="obs-transfer-poc"></a>L · [P07/P03](phase/00-poc/tasks.md) | <a id="obs-transfer-prototype"></a>H · [T04](phase/01-prototype/tasks.md#task-t04) | <a id="obs-transfer-mvp"></a>H · [M02](phase/02-mvp/tasks.md#task-m02) | <a id="obs-transfer-production"></a>H · [O05](phase/03-production/tasks.md#task-o05) |
| [SSR UI](observability.md#sig-ui) | <a id="obs-ui-poc"></a>D · [P04](phase/00-poc/tasks.md#task-p04) | <a id="obs-ui-prototype"></a>H · [T03](phase/01-prototype/tasks.md#task-t03) | <a id="obs-ui-mvp"></a>H · [M02](phase/02-mvp/tasks.md#task-m02) | <a id="obs-ui-production"></a>H · [O03](phase/03-production/tasks.md#task-o03) |
| [Webhook Delivery](observability.md#sig-webhook) | <a id="obs-webhook-poc"></a>D · [P04](phase/00-poc/tasks.md#task-p04) | <a id="obs-webhook-prototype"></a>H · [T05](phase/01-prototype/tasks.md#task-t05) | <a id="obs-webhook-mvp"></a>H · [M05](phase/02-mvp/tasks.md#task-m05) | <a id="obs-webhook-production"></a>H · [O03](phase/03-production/tasks.md#task-o03) |
| [Export](observability.md#sig-export) | <a id="obs-export-poc"></a>D · [P04](phase/00-poc/tasks.md#task-p04) | <a id="obs-export-prototype"></a>H · [T06](phase/01-prototype/tasks.md#task-t06) | <a id="obs-export-mvp"></a>H · [M06](phase/02-mvp/tasks.md#task-m06) | <a id="obs-export-production"></a>H · [O02](phase/03-production/tasks.md#task-o02) |
| [Assistant](observability.md#sig-assistant) | <a id="obs-assistant-poc"></a>D · [P04](phase/00-poc/tasks.md#task-p04) | <a id="obs-assistant-prototype"></a>C · [T07](phase/01-prototype/tasks.md#task-t07) | <a id="obs-assistant-mvp"></a>C · [M03](phase/02-mvp/tasks.md#task-m03) | <a id="obs-assistant-production"></a>C · [O04](phase/03-production/tasks.md#task-o04) |

## Operation checks

For each active role, trace the normal path below to its owner-confirmed outcome. Inject the listed fault, remove it and repeat. Compare counters and timings for all three runs and explain every missing hop. For a disabled capability, use its source task to verify the activation prerequisite remains unmet, the route or trigger is closed and an attempted operation has no effect. For a fixture, record only the simulated scope.

| Role | Trace boundary | Fault and recovery check | Additional measurements |
| --- | --- | --- | --- |
| <a id="sig-gateway"></a>MLflow Gateway | SDK admission → private RPC | Reject an expired grant, renew and retry without a write on denial | denials, RPC latency |
| <a id="sig-core"></a>Metadata Core | run or alias → D1 transaction → outbox | Interrupt after commit, retry and verify one version, lineage and intent | commit failures, relay age |
| <a id="sig-transfer"></a>Artifact Transfer | multipart reservation → R2 verification → pointer | Lose publication after completion and recover one visible generation without logging signed URLs | pending age, orphan count |
| <a id="sig-ui"></a>SSR UI | scoped search → Core → render | Expire the session mid-page, reauthenticate and confirm no foreign rows | render latency, denied reads |
| <a id="sig-webhook"></a>Webhook Delivery | event → authorized send → durable settlement | Duplicate a wakeup and deliver a late dispatch mark, then verify one receipt and no replay after revocation | attempt count, oldest pending, DLQ depth |
| <a id="sig-export"></a>Export | Workflow checkpoint → verified manifest | Interrupt a chunk and resume without publishing a partial export | checkpoint age, resumed jobs |
| <a id="sig-assistant"></a>Assistant | tool grant → quota reservation → provider stub | Retry a timeout across midnight and verify a single charge or disabled-mode denial | reserved units, unknown outcomes |

<a id="gate-observed"></a>
## OBS-v1 · Evidence before refinement

Apply **Working → Observed → Refined → Assured → Secured → Fine-tuned → Extended** to each feature increment, starting with the first functional Worker. Preserve minimum authorization and safe effects from the start. The operation owner can hand off partial work. Hold only the affected slice before refinement until an independent reviewer accepts its evidence. Continue unrelated work, containment, cleanup and repairs. A plan, configuration, CI pass or sampled trace alone earns no runtime credit.

### Acceptance by stage

| Stage | Required work and evidence, cumulative |
| --- | --- |
| PoC | Run a synthetic success, controlled failure and recovery through the real entrypoint or designated fixture. Inspect structured logs, the invocation trace and the role-specific counters or timings. Check redaction on both automatic and application capture. Record the local baseline, query procedure, runtime limits and gaps. |
| Prototype | Reproduce the operation across active boundaries, including retry, denial and duplicate handling where applicable. Verify the expected joins, durable effects and recovery. Require an isolated Cloudflare witness for every serving Worker, including hosts of embedded roles, before exit. Record queries, version, configuration, resource baseline, sampling, cost and missing spans. |
| MVP | Run the approved workload. Verify scoped dashboards, thresholds and alert delivery to the responsible operator, then recovery and clearing. Exercise telemetry loss and readiness pause with heartbeat still visible, restore the dependency and verify admission resumes. Approve retention, access, sampling and spend limits. |
| Production | Agree SLO population, numerator, denominator, window, missing-data treatment and error budget with the owner. Rehearse an incident, sink outage, canary stop and compatible rollback. Verify continuous collection, release comparisons, detection of missing signals, cost controls, retention and disposal. |

**First hosted use takes precedence.** Before the first deployed exercise, configure [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) and [Traces](https://developers.cloudflare.com/workers/observability/traces/) explicitly in the effective environment. During that exercise read both back and query [Workers Metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) for the same script, version where available, environment and UTC interval. If a stage originally used local fixtures only, add a small authorized synthetic deployment after local correctness and before Prototype exit. Reuse the earliest safe bootstrap prerequisites without pulling forward pilot admission, live integrations or load tests. Missing authority or isolation leaves the hosted gate open.

### What to inspect

- **Logs.** Use allowlisted operation, role, environment, release, bounded outcome and reason, duration and a protected opaque correlation reference. Filter first by release and time, then by operation and outcome. Inspect a success and denial or fault and compare to the owning receipt. Scan automatic invocation records, exception fields, spans and exports with synthetic sentinels. Exclude credentials, raw identities, bearer material, URLs, query strings, bodies, private data and unfiltered errors. Disable unsafe capture before exercising the path.
- **Traces.** Start at ingress or the trigger. Inspect the binding, Durable Object, storage or provider call and terminal outcome. Record enqueue, receive, claim, durable commit, retry and acknowledgment separately where used. Link Queue and Workflow attempts by safe operation reference and attempt number across split traces. Verify both ends of shared paths against their own builds. Preserve ordering and duplicate suppression with independent receipts.
- **Metrics.** Report invocation and logical completion counts separately, errors by class, latency distribution in ms, CPU and memory scope, retries, dependency failures, heartbeat freshness, readiness reason and backlog age in seconds when relevant. Group by bounded role, operation and result, never raw IDs. Compare an idle baseline, injected fault and recovery. Missing data is unknown. Exact counts and product audit require durable records independent of sampled telemetry.
- **Local and Wasm.** Use [Local Explorer](https://developers.cloudflare.com/workers/local-development/local-explorer/) where supported, or capture equivalent local spans, structured events and test counters. Mark local CPU and memory proxies explicitly. For Rust/Wasm isolate module load, initialization, invocation, trap, host call and dependency time. Compare cold and warm requests. Record linear memory separately from whole-isolate evidence and state unavailable measurements. Keep existing runtime qualification gates.

### Access, exceptions and cleanup

1. **Before** the test, identify the candidate, scope, task, owner and independent reviewer. Inventory all bindings, telemetry readers, destinations, retention, sampling, cost ceiling, restoration steps and temporary resources. Prefer pinned OpenTofu/Terraform with scoped self-service CLI or dashboard steps. Use an environment-scoped reader distinct from the deployment identity. Demonstrate permitted lookup and denial outside scope. No dependency on Cloudflare Support or tickets.
2. **During** the test, use full trace sampling only for bounded, approved synthetic traffic where safe. Preserve stricter project restrictions and separately approved production rates. Stop on disclosure, scope drift, exceeded limits or uncertain effects. Quarantine and reconcile outstanding work before retrying. Keep the service safe when the sink is unavailable.
3. **After** the test, restore sampling and permissions, drain or fence remaining work, retire temporary resources, verify deletion or record approved retention with a custodian and deadline. Preserve only redacted evidence and reproducible query instructions. Recheck the baseline and revoked access.
4. **Restricted signals** require a security rationale, owner, independently approved substitute, positive and negative tests, linked result and review trigger. Use caller spans, safe counters or an independent probe when capture is prohibited. Never turn on a forbidden signal to satisfy this gate. Unavailable signals without approved substitutes remain open.
5. **Handoff** the tested commit, config identity, actual environment, window, role, operation, three signal verdicts, success, failure, recovery, correlation and redaction results, stage checks, gaps, cleanup and evidence links. Recheck changed code, bindings, runtime, instrumentation and affected callers or consumers. Carry forward unaffected evidence only with a linked review of impact and matching scope. No previous pass automatically qualifies another consumer or environment.
