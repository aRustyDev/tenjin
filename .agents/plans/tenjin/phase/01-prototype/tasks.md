# Prototype tasks

| ID | Work | Depends on | Acceptance |
| --- | --- | --- | --- |
| <a id="task-t01"></a>T01 | Qualify pinned endpoint and error matrix | P04 | Give every selected SDK route a method, fields, error, retry class and pinned upstream case. Capture a synthetic dataset input, its run, a logged model from that run and a Registry version referencing the model. Retain expected relationships across reads using fixture labels so T02 and M02 can compare independently allocated IDs. Track route comparisons through T08. |
| <a id="task-t02"></a>T02 | Qualify D1 tracking, registry and outbox transactions | T01 | Prove atomic source, FTS and outbox writes, concurrent versions, alias changes, immutable params and metric retries. Read back the T01 lineage relationships through the SDK and compare them with the pinned results. Lose a create response after commit and confirm no automatic duplicate allocation. |
| <a id="task-t03"></a>T03 | Adapt SSR and scoped search | T02 | C-05. Immediate tag/FTS results, counts, suggestions, cursors and SSR hydration obey actor scope. CSRF failure leaves state intact. Use the shared synthetic HTML report to verify the default download action and isolation of any offered inline preview in the browser. |
| <a id="task-t04"></a>T04 | Qualify storage profiles and artifact recovery | T02 | Confirm bucket and URI routing and attachment headers for the same HTML report used by T03. Starting from the P03 recipe, complete in R2, lose D1 publication and deliver SDK abort. Record the trigger, one verified publication, terminal catalog state and object digest for M02. A live source pin excludes purge. |
| <a id="task-t05"></a>T05 | Prove webhook fan-out, signing modes and settlement | T02 | Exercise two subscribers, optional signing, synchronous test and duplicate Queue messages. Allow the consumer to finish before the dispatch mark and verify success survives a late update. |
| <a id="task-t06"></a>T06 | Prove export Workflow with fixture data | T02 | Duplicate start, interrupted chunk and manifest-before-ready failure recover the same job from verified fixture data. Partial results remain unavailable. |
| <a id="task-t07"></a>T07 | Prove optional Assistant with provider stub when developed | T02 | With a provider stub, a timed-out request repeated across UTC midnight has one original charge and initial dispatch. A revoked tool read is denied. |
| <a id="task-t08"></a>T08 | Exercise boundary failure and record prototype evidence | T03,T04,T05,T06 | Collect all selected-route comparisons and the four required branch results. Exercise wrong audience, expiry, CI fixture revocation, scoped paging and timeout after commit. Capture readiness loss and recovery. Hand evidence or open failures to M01. Preserve reusable recipes, then retire test identities, receivers and provider stubs after confirming they cannot serve pilot traffic. |

All tasks are proposed. Cross-phase IDs refer to earlier [phase task registers](../../ROADMAP.md). Record candidate, environment and evidence before marking a task passed. [Phase plan](plan.md)

Use the F05 download policy for the shared T03/T04 report. The default download must be an attachment. An inline preview, if offered, uses either an isolated origin without Tenjin cookies or a sandbox that excludes scripts and same-origin privileges. [F05 data ledger](../../worker-seams/flows.md#f05--resolve-list-and-download--metadata-core-artifact-transfer)

Use the [pinned method matrix](../../worker-seams/contracts.md#mlflow-3180-public-routes) for T01, the [recovery tables](../../worker-seams/recovery.md) for T02/T04–T07, and the [operating gates](../../worker-seams/operations.md#release-and-recovery-gates) for T08.

<!-- OBS-v1 -->
## Worker observability acceptance

For Prototype, verify the active Worker and binding paths on an isolated deployment before exit. Keep non-serving fixtures explicitly scoped. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
