# T06 local recovery qualification

The local Workflow harness exercises synthetic D1, R2 and private Core service bindings. `recovery-orchestrator.mjs` reconciles a pending start or a replacement for an expired ledger fence using deterministic Workflow IDs. A duplicate or ambiguous create is reconciled against that same ID. The scheduled claim compares the saved owner, fence and control version; pause advances the fence atomically with durable intent. The operator control CAS and scheduled claim each check the principal credential and the complete frozen read/export scope inside the same D1 conditional write. The local operator identifies the credential from its bearer digest. The durable pause revokes the active fence without issuing a delayed runtime pause to an instance that may no longer be the holder. Resume is persisted first and a later tick reconciles it. This remains a fixture, with no public route, hosted schedule or live R2 binding.

The local restart test deliberately distinguishes native automatic restart, a persisted retry boundary, and explicit or scheduled takeover. The first two can remain blocked even when the latter pass. A blocked native restart must not be represented as a pass or as evidence of hosted behavior. The harness captures the state of the first page, second-page intent, fence, lease and retry journal while keeping partial exports unavailable. The retry journal probe is tied to the pinned Miniflare version and is diagnostic only.

Core and export OBS-v1 logs, metrics and traces require independently reviewed evidence; these local behavioral tests do not establish hosted telemetry readiness. Avoid including bearer credentials or row contents in operational logs.

## Local retry wakeup comparison

The pinned local Workflows engine was tested with the same one-time failed
second page and a persisted ten-second retry. In the uninterrupted control,
the retry ran and the original instance completed 101 rows. After disposing
and recreating Miniflare, the retry remained pending and due while the original
instance reported running and the ledger remained at 100 rows. An explicit
pause/resume after recreation completed the same 101-row job. Scheduled recovery
and an explicit takeover also completed, but are separate controls.

Run the observations separately with node tests/t06/workflow-restart.mjs
and each of these arguments: --uninterrupted, --retry-boundary,
--overdue-restart, --resume-control, --scheduled-repeat, and --takeover.

The overdue-restart case keeps the local runtime stopped until the persisted
retry becomes due, then starts it without changing the journal or clock. It
remained blocked at 100 rows, as did the ordinary recreated-runtime case.
Each blocked case exits 2, retains an active fence and refuses partial
downloads. The journal probe is specific to the pinned runtime and its
classification must not trigger pause, resume or takeover. The source
and evidence support a local wakeup gap across runtime recreation; they do not
prove a hosted runtime failure or establish its underlying cause.

Run python3 -B -m unittest discover -s tests/t06 -p test_workflow_retry_probe.py
to check the read-only probe's matching of the failing page and first attempt,
deadline, and later removal. These synthetic SQLite tests do not establish
hosted workflow behavior. All temporary journals and runtime state are removed
by their fixtures after each invocation.

## One-shot unattended repair after lease expiry

The local watchdog fixture arms a per-job SQLite Durable Object before a
duplicate-safe start. Its only input is an admitted job reference. The local
test uses a 13-second initial lease, a 14-second wake and a 19-second quiet
period after Miniflare is recreated. These are synthetic test parameters.
The alarm defers a still-live claim. At expiry it rechecks permissions and
uses the existing versioned reconciler. The replacement must independently
win the conditional D1 claim. Paused or revoked work cannot publish.

With the local fixture environment run
`node tests/t06/workflow-restart.mjs` separately with `--watchdog-restart`,
`--watchdog-retry`, `--watchdog-paused` and `--watchdog-revoked`. Inspect
`t06.local.watchdog`. Both interruption cases must publish once before the
first binding read, retain page one, verify page two against its original
intent and stream 101 verified rows. The two negative cases must retain the
partial job privately with zero ready transitions.

This exercises a replacement at a new fence. Keep the unmodified no-argument
and `--retry-boundary` controls separate. Their original instance still
stalls. No production binding, recurring repair, automatic recovery of a
second interrupted replacement or hosted behavior is claimed.
