# Tenjin T05 local webhook fixture preparation

The private D1 dead-letter primitive requires an active, unexpired claim fence for the affected attempt. A stale notification, a released claim, or a terminal success cannot mark an obligation exhausted. This is local fencing evidence. A production DLQ consumer must independently establish that the current attempt actually reached its configured exhaustion condition.

The receiver fixture binds two independent listeners on `127.0.0.1` and keeps each receiver's POST attempts distinct from deduplicated effects. Its scripted responses support success, rejection, recording an effect before dropping the acknowledgment, and a bounded timeout after the effect. `receiver_pair` stops and closes both listeners on exit. The fixture holds synthetic data in memory and does not provision hosted resources.

Run the self-test from the repository root with `python3.12 -m unittest discover -s fixtures/t05 -v`. Compare P01's captured upstream records with `python3.12 fixtures/t05/compare_oracle.py /path/to/webhooks.json --secret tenjin-p01-fixture-secret`. The comparator checks the retained UTF-8 bytes, payload fields, MLflow ID and timestamp headers, HMAC and unsigned case. The secret is a public synthetic fixture value.

<a id="gate-receiver"></a>
## Two receiver control

- **Source** — [T05 task](../../../../.agents/plans/tenjin/phase/01-prototype/tasks.md#task-t05)
- **Action** — Send a rejection, lost acknowledgment, and retry to one receiver and a successful send to another. Compare separate attempts and effects.
- **Expected** — Three attempts and one effect on the first receiver, one attempt and one effect on the other.
- **Status** — Passed locally using Python 3.12 and loopback. This checks the receiver, not a Tenjin or Aethersprite delivery candidate.

<a id="gate-signature"></a>
## Exact body signature

- **Action** — Verify a synthetic `v1` HMAC and change one body byte.
- **Expected** — The original passes and the modified body fails.
- **Status** — Passed locally. The upstream comparison also passed against four P01 records, including two signed and two unsigned records covering synchronous tests and Registry events. Command: `python3.12 fixtures/t05/compare_oracle.py /private/tmp/tenjin-p01-oracle/docs/fixtures/p01/webhooks.json --secret tenjin-p01-fixture-secret`. The P01 capture is held in the separate P01 worktree.

<a id="gate-timeout"></a>
## Bounded receiver timeout

- **Action** — Apply one effect, hold the response past the local HTTP client timeout, and inspect the receiver.
- **Expected** — One attempted POST and one effect.
- **Status** — Passed locally. This does not establish the candidate synchronous test retry policy.

<a id="gate-distributed"></a>
## Candidate transport and policy cases

- **Status** — Planned. These cases require an implementation with observable durable state and authorized administration. No candidate result is asserted by the receiver tests.
- Two subscriptions match their configured events independently. Verify signed and unsigned sends, omission of signature on unsigned delivery, and preserving the configured secret when update omits it.
- An inaccessible configured key withholds sending and retains the delivery obligation. Synchronous test checks authorized and denied calls, pinned response shape, and no automatic resend after ambiguous timeout.
- Inject duplicate wakeups, a dispatch mark after success, stale attempt holders, and DLQ update after success. Check one terminal successful receipt and independently recorded receiver effects.
- Lose an acknowledgment after the effect, retry with the same receiver-visible ID, then perform authorized replay with a new generation and ID. Change subscription policy before replay and inspect the selected recipient and audit history.
- **Prerequisites** — P01 captures, Tenjin T02 and the chosen transport. Shared T05 also requires applicable Aethersprite T08–T10. Hosted activation requires M05.

Use isolated fixture identities, synthetic keys and controlled receivers. Before execution reset receiver state. After execution stop new sends, reconcile or retain uncertain attempts and receipts, shut down listeners, and remove temporary credentials and scratch state. Preserve sanitized results and identify the owner of any unresolved hold.

<a id="gate-local-transport-model"></a>
## Local transport model

`fixtures/t05/local_adapter.py` is an in-memory compatibility model with a loopback-only HTTP sender. It reads committed pending rows produced by the real Core schema and triggers in an isolated SQLite fixture, preserves separate dispatch and outcome fields, and models fenced settlement and audited replay. It leaves the T02 pending-only outbox schema unchanged. Timestamp, tags and description are synthetic inputs because the current event snapshot does not include all upstream fields. It is not a deployed Worker or an Aethersprite implementation.

Run `/private/tmp/tenjin-p01-venv/bin/python -B -m unittest discover -s fixtures/t05 -v` using the existing MLflow 3.18.0 environment, or any compatible Python 3.12 interpreter. Ten tests passed locally. They compare all four captured payloads and headers byte for byte, send signed and unsigned messages to two loopback receivers, and exercise committed Core outbox rows, rollback, secret-preserving fixture policy updates, lost acknowledgment and retry, duplicate admission, stale settlement, late dispatch, dead-letter after success, missing key, changed subscription revision, denied replay, replay after revision change, and synchronous timeout without resend. A mixed batch records unsupported types separately without blocking supported deliveries. Repeated polling retains the first timestamp in memory. No external credentials, hosted endpoints or live R2 are used. Both listeners close on exit and their state is in memory.

The fixture does not prove durable state, actual Queue or DLQ behavior, the deployed Core event interface, a real Aethersprite profile, replay authorization or a pinned synchronous SDK response contract. Unsupported rows remain pending in Core, and the unsupported inventory is in memory only. It models authorization, policy update and secret lookup as supplied fixture policy. T05 remains open until the selected transport, T02, signing custody and the complete T05 acceptance cases are independently qualified. Hosted webhook activation remains off.

## Local durable event and receipt primitives

Migration `0007_hook_receipts.sql` captures each new Registry event's type, original payload and timestamp in the same D1 transaction as its source write. Snapshot updates and deletions fail. Existing events receive no invented timestamps and cannot be admitted through these primitives. The private `hook-state.mjs` functions create an idempotent delivery receipt, fence leases, recheck the latest enabled subscription revision at claim, settle only a current unexpired claim, and prevent a delayed dispatch mark or dead-letter update from overwriting success. These functions expose no route and do not send messages. They require a trusted, authorized caller that performs the remaining send-time policy checks.

Run `MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/t05/durable-state.mjs` with disposable local D1. The fixture tests transaction rollback on snapshot failure, historical-event hold, two subscriptions, idempotent admission, claim expiry and stale-fence rejection, success with late dispatch and dead-letter, and a disabled newer subscription revision. Miniflare is disposed on exit. This is not evidence of a durable Queue, replay, active egress, migration of historical pending deliveries, or an actual shared Aethersprite integration. Mapping Registry event fields into complete MLflow payloads and independent review also remain open.
