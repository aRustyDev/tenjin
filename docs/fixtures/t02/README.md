# T02 local transaction preparation

This local slice applies `workers/core/migrations/0004_local_transactions.sql` after the existing schema, tracking, artifact and registry SQL. The migration backfills Registry and tracking search and adds synthetic subscription revisions, immutable event snapshots and pending deliveries. Registry inserts and alias changes execute FTS, actor audit and outbox triggers in their source transaction. Registry writes require this migration and fail closed if it is absent. Actor IDs come from the credential verified in the guarded mutation. No worker reads or dispatches the pending deliveries. Subscription records have no destinations or credentials.

Run with Node and a locally installed Miniflare module:

```sh
MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/t02/workerd.mjs
```

The test runs Gateway and Core in workerd against disposable local D1. It seeds only synthetic catalog records. It covers concurrent model version allocations, immutable pins, current subscription revisions, failed index and delivery writes rolling back their source changes, alias and tracking search, identical parameter and metric retries, latest-value selection, and expired or revoked credentials. A test-only service binding loses committed named-model and numeric-version create responses. For each, it counts one stock SDK attempt, one durable allocation and one event. A deliberate trigger injects the delivery failure and is removed in the fixture. The database and workers are disposed on exit.

This is preparation, not full T02 acceptance. It does not exercise hosted D1 or hosted webhooks. Full lineage routes, scoped search and the T01 comparison remain open. Track the four normalized fixture labels `dataset`, `run`, `logged-model` and `registry-version`. Compare the Registry source through both raw and SDK reads with `models:/<logged-model-id>` allocated in the tested environment. Independently compare dataset input, run output and source run. The reverse Registry tag is supplemental. The pinned upstream omits the literal model ID field.

No Queue, delivery worker, R2, hosted webhook, or external credential is used. Recreate the local D1 fixture to remove its synthetic rows. Retire this fixture and its pending delivery data when the qualified T02 harness supersedes it.

The migration test starts with an existing catalog, validates FTS backfill
without new events and exercises a fixture-only scoped tag query across two
experiments. Removing a grant immediately hides the other experiment. The
Gateway denies a neighbor write. Alias reads separately lose source and
model access, then recover with no audit, event or delivery changes. The
scoped SQL probe does not qualify the public search or paging interfaces.
