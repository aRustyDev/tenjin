# T06 local recovery diagnostics

The local fixture journal in `workers/export/recovery-diagnostics.mjs` records
operator intent with a versioned compare-and-swap. A stale writer cannot clear
a newer pause. `diagnoseRecovery` classifies snapshots without changing a job,
Workflow, or claim. This is an experimental local aid, not an authorization or
runtime control. Its table is deliberately fixture-owned; the test constructs
it in a temporary SQLite database and verifies it after reopening the database.

The pinned Wrangler 4.170.0 local Workflow retry-boundary witness can persist a
failed page attempt and still report `running` after the runtime restarts. An
active lease and this status do not establish whether execution is stalled or
slow. Explicit takeover after simulated lease expiry is a separate control, not
automatic restart evidence. Do not treat a diagnostic classification as proof
that an instance is safe to restart.

Before automatic recovery or operator pause is supported, integrate a durable,
authorized intent with all claim and publication transactions; define atomic
pause-versus-takeover ordering; ensure stale holders cannot publish; and qualify
a runtime operation for a stuck running instance without overriding concurrent
pause. Exercise duplicate ticks, expired and live leases, stale writes, runtime
restart, authorization withdrawal, and concurrent pause/resume in an isolated
fixture. Verify hosted behavior separately before enabling it. This fixture
neither enables a scheduler nor changes existing Workflow control.
