# Prototype plan

Turn the PoC path into testable contracts between Workers. Start at P04 with its pinned SDK fixtures and managed-source evidence. Use separate UI, Gateway, Core and Artifact Transfer boundaries, isolated D1/R2 and a private Webhook Delivery consumer with an isolated Queue, DLQ, vault and receiver. Identity fixtures, deterministic export pages and an optional provider stub have explicit limits on the evidence they supply.

| Prerequisite | Required contract | Verification and expected result |
| --- | --- | --- |
| P04 → T01 → T02 | F00–F03 · Gateway preserves the selected route contracts. Core owns grants, tracking, registry, FTS and outbox transactions. | T01 records the pinned oracle, fields, error and retry class for each selected route. Compare actual responses as the surfaces become available. Exercise expired and wrong-audience grants, revoked fixture CI rights, concurrent version creates, immutable-param conflicts and metric retries. Lose a create response after commit. Gateway must not repeat the allocation. Compare SDK results and D1 changes. |
| T02 → T03 | F01 · UI calls Core.Browser for scoped FTS and exact tag filters. | Change tags then search immediately. Verify SSR HTML, hydration, counts, suggestions, and cursors contain only authorized data. Test another actor's cursor, CSRF rejection and cache controls. Test pinned SDK search independently (C-05). |
| T02 → T04 | F03–F06 · Transfer routes by bucket and recovers upload intents using Core claims. | Complete in R2, lose D1 publication, then deliver the SDK abort. Verify the physical object survives and reconciliation publishes it once. Race a purge against a live registered source and check that its pinned bytes survive. Check authorized external URI and bucket routing (C-03/C-04/C-06). |
| T02 → T05 | F07/F08 · Core commits the event and subscriber deliveries. Webhook Delivery claims through Core.HookState and settles after a durable result. | Use two approved receivers, one signed and one unsigned. Exercise synchronous test and real delivery. Duplicate a message and delay the relay dispatch update until the consumer succeeds. Each subscriber gets a distinct delivery ID, automatic retries reuse it, and each ledger keeps one terminal result (C-07). |
| T02 → T06 | F09 · Core owns job state and bounds. Export reads scoped fixture pages and writes chunks and an immutable manifest. | Duplicate a schedule occurrence, interrupt a chunk, then lose the ready write after manifest creation. Resume the same job, verify the chunk digests and manifest and observe one ready transition. Partial output stays inaccessible. Carry the fixture into hosted C-11. |
| T02 → T07, when pursuing Assistant | F10 · Assistant checks scope through Core.AssistantRead and charges the org/day quota before provider dispatch. | With a provider stub, time out after admission and retry across UTC midnight. Inspect one charge and one initial dispatch. Recheck rights on a tool read. This evidence is required for the enabled MVP branch. |

**Handoff to MVP.** T08 joins T03, T04, T05 and T06, checks the selected route results against T01, and records the failing dependency, readiness signal and outcome after recovery. Include the verified route ledger, role-scoped SSR results, delivery receipts and fixture-backed export results. M01 uses those records to repeat the checks with real Access and CI identities. T07 can proceed independently of this join.

[Stage invariants](spec.md) · [Feature cut](features.md) · [Tasks](tasks.md) · [Evidence record](../../ROADMAP.md#qualification-evidence) · [Recovery tables](../../worker-seams/recovery.md)

## Integration handoff and temporary resources

T08 gathers T01–T06 evidence, including the injected timeout after commit and observed durable states. Include T07 only when the Assistant branch is developed. Record the isolated environment, named owner, test receiver and Queue, identities, Workflow fixtures and any provider stub. Hand reusable recipes and unresolved differences to M01. Confirm test identities, destinations and stubs cannot serve pilot traffic, then retire them after evidence and recovery needs are accounted for. [Handoff register](../../ROADMAP.md#development-handoffs-and-temporary-work)

<!-- OBS-v1 -->
## Worker observability acceptance

Keep optional application telemetry off by default. Operational health remains mandatory. Distinguish MLflow experiment metrics from service metrics. P04 reviews scoped receipts. At T02 compare atomic metadata, FTS and outbox commits on retry. T08 joins the selected Prototype paths. Keep T05 and M05 separately gated for the chosen transport, with isolated receivers and no implicit webhook enablement. Preserve T08 → M01 and M07 admission dependencies. See [Tenjin OBS-v1](../../observability.md#task-observe).
