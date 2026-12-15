# P04 evidence handoff

## 2026-12-15 joined SDK interruption rerun

P03 was repeated on local candidate `5b7ae2b030cb0e62214ca868810aee4603ca9c6f`, based on main `0a09be63dd0e71c0d09aeec666ea6184aae07a20`, with stock MLflow 3.18.0, local Gateway, Core, Transfer and D1, and the dedicated isolated R2 bucket. Hosted webhooks remained off. After one part completed, the test-only transport wrapper yielded one MiB of the second part's declared eight MiB body and raised a connection error. The SDK reported failure and aborted the original reservation. Its artifact remained hidden. A subsequent stock SDK upload used a distinct reservation and provider receipt, then downloaded with a matching SHA-256 digest. Explicit reconciliation and replay returned the original aborted terminal outcome. The separate lost-completion case exercised fenced reconciliation to available.

A loopback control confirmed that a receiving server observed the partial body. The R2 service does not expose an independent receipt for the partial bytes. Empty and 128 MiB round trips, P06 version and alias loading, URL renewal, pinned digest checks, scope denials and expiry handling also passed. The fixture reconciled 13 creation intents into ten deleted objects and three aborted uploads. Its post-run preflight passed complete empty object and multipart inventories, privacy, lifecycle, locks, notification and writer-scope checks.

An independent verifier confirmed the complete empty object and multipart inventories, private bucket configuration, and all 13 journal intents reconciled. Following that review, all three scoped tokens were deleted and their records returned 404. The writer and reader S3 credentials and the inspector API credential each returned 401. OpenTofu destroyed the dedicated bucket, and authenticated Cloudflare readback returned 404 with code 10006. OpenTofu state was empty and the protected 1Password backup matched the local state. The temporary issuer was identified against the protected issuance record, deleted, and returned 401 on verification.

The independent verifier repeated the post-retirement readback and confirmed bucket absence with HTTP 404 and code 10006, S3 HTTP 401 for both writer and reader, API HTTP 401 for the inspector and issuer, and empty local OpenTofu state.

The original interrupted receipt and the successful retry receipt have sanitized SHA-256 identifier prefixes `0d3258fe1d20` and `32e13d2fa354`, respectively. For T04, the retried 16 MiB fixture consists of byte `0x61` repeated and has SHA-256 `5b6ff2e19d0da0fe323061018fc381393492884e74af8296c81ab9cb2694783a`. These labels correlate receipts and do not replace the protected journal.

P02 was rechecked on 2026-12-15 in this worktree at `bb2fc5ba9900274aa760bb47344c4274413b481a`. The only change since candidate `5b7ae2b030cb0e62214ca868810aee4603ca9c6f` was this handoff document. With the pinned Python environment and Miniflare, `PYTHON=/private/tmp/tenjin-p01-venv/bin/python MINIFLARE_MODULE=/opt/homebrew/Cellar/wrangler/4.170.0/libexec/lib/node_modules/wrangler/node_modules/miniflare/dist/src/index.js node tests/p02/workerd.mjs` passed stock SDK experiment and run creation, parameter, metric and tag write/read, duplicate creation and immutable-parameter behavior through workerd Gateway, its Core service binding and local D1. `PYTHON=/private/tmp/tenjin-p01-venv/bin/python node tests/p02/sdk.mjs` passed those tracking checks and foreign and revoked access denial on the local SQLite and loopback fixture. Both processes exited zero and disposed their local state. See the [P02 fixture](../p02/README.md).

T01 preparation is in the separate local branch `codex/tenjin-t01-oracle` at `50fec9ac1164008a853fdf0aaf02d9bd1d5dabd1`, with fixture `docs/fixtures/t01/lineage.json` and its README. That local branch is a preparation input and requires its own review.

**P04 disposition: accepted for the isolated PoC** by the independent verifier chat `01a27bbd-a016-71b3-af73-e97b8d066ae9`, after review of the handoff at `e325d8d` and the named runtime candidate `5b7ae2b030cb0e62214ca868810aee4603ca9c6f`. The review covered the P02 result, receipt labels, retry digest, T01 fixture identification, live P03/P06 evidence and independent teardown readback. The candidate uses local Workers and D1 with isolated R2. Hosted reconciliation Workflow behavior and an independent R2 count of the interrupted request bytes remain unverified. Preserve the protected journal and log under `/private/tmp/tenjin-r2-infrastructure/` without publishing identifiers or signed URLs.

This draft records the PoC handoff for T01 and T04. The test target is Tenjin
main at `1cf9bc4d9b08c190b17663346051b969c3d3f692`, with the local
mid-transfer witness changes in this branch. The SDK oracle is
[MLflow 3.18.0](../p01/oracle.json). The real storage target is the dedicated,
private `woven-tenjin-r2-qualification` bucket in Woven. Gateway, Core,
Transfer and D1 run locally; no hosted webhooks are configured.

## Evidence already captured

- P02 and P05: the local fixture uses a synthetic scoped credential and
  creates the experiment and run through the stock SDK.
- P03: on 2026-12-15, the stock SDK completed direct R2 upload and download of
  zero-byte and 128 MiB artifacts. Their SHA-256 digests were
  `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`
  and `a626d17da2e502f5b4b8e3ebd23f0bf9daef6255688d8e0bb482b3ae3794a682`.
- Recovery: the live fixture observed an SDK retry after a lost completion
  reply, rejected a live claim, invoked private Core reconciliation after the
  claim expired, and replayed the terminal outcome. The original and retry
  reservations became available.
- P06: the live witness loaded a multi-file model by version and alias, moved
  the alias and replaced a file. Expired URL renewal retained the original
  pinned digests; a fresh alias load returned the new version. Scoped
  authorization, rejected registrations and abandoned-upload expiry passed.
- Teardown of that run reconciled 11 creation intents into nine deleted
  objects and two aborted uploads. The following read-only preflight found
  zero objects and zero multipart uploads.

The two lost-completion reservations appeared in the protected journal after
the first expiry-abort case. Their sanitized correlation labels are below.
Each label is the first 12 hexadecimal characters of the SHA-256 digest of
the corresponding identifier. These labels are for correlation, not a
replacement for the protected receipts.

| Reservation | Upload receipt | Provider receipt | Object key | Teardown |
| --- | --- | --- | --- | --- |
| Original | `9f2b9f655e07` | `39de56208ccb` | `4dfe1082b26e` | Deleted |
| SDK retry | `178431830719` | `1bd0e5683d86` | `5b69d4e6d411` | Deleted |

## P03 mid-transfer and retirement

On 2026-12-15 the live R2 witness passed the interruption and recovery case.
The client flushed one MiB of an eight MiB declared PUT to the socket and
closed the connection before sending the rest. The artifact remained hidden.
The retry used the original upload and provider receipt, Core acquired its
completion claim and published the artifact, and completion replay succeeded.
The retrieved five-byte content matched `retry`, whose SHA-256 digest is
`06b29bb318814108e94270528fe7994c096308b3692923723bf1ae6f98d50b4f`.

The interrupted upload's sanitized receipt, provider and object-key labels
are `612ad9210e33`, `13a5e7ab79de` and `85db086c0f43`. The journal
records creating, uploading, completing and deleted, in order. The local
control confirms a server received an incomplete body. R2 does not expose an
independent receipt confirming how many interrupted bytes it received.

The live fixture reconciled 12 creation intents into ten deleted objects and
two aborted uploads. Its separate post-run read-only preflight confirmed
empty object and multipart inventories and passed privacy, lifecycle, locks,
notifications and credential-scope checks. An independent chat subsequently
reconciled all 23 creation intents across the two runs and used the existing
Woven provisioning credential for separate read-only S3 listings. Both
complete listings returned zero objects and zero multipart uploads. The chat
also independently confirmed privacy, locks, lifecycle and the no-notification
configuration.

The synthetic local credential was revoked by the fixture. On 2026-12-15 the
dedicated R2 object and inspector tokens were deleted. Cloudflare token
readback returned 404 for each. After propagation, an S3 listing using the
former object credential returned 401, and Cloudflare verification using the
former inspector credential returned 401. The temporary token-management
issuer was also deleted and its verification returned 401. The object key
briefly remained usable immediately after deletion; see Cloudflare's
[R2 IAM consistency behavior](https://developers.cloudflare.com/r2/reference/consistency/).
The disabled credential values remain in 1Password for operator cleanup.
The independent chat tested all three retired credentials and observed 401
responses. Its Woven credential could not independently read token records;
the original retirement output records 404 for both fixture token records.

On 2026-12-15 OpenTofu applied a plan containing only the dedicated bucket
deletion. Cloudflare bucket readback returned HTTP 404 with code 10006, and
the local OpenTofu state listed no resources. The protected state backup in
1Password was updated and verified against the post-retirement state. An
independent chat repeated the authenticated Cloudflare bucket read at
17:10:30 EST and confirmed HTTP 404 and error code 10006.

The original protected journal and log remain outside the repository under
`/private/tmp/tenjin-r2-infrastructure/`. They contain identifiers and must
not be published. The fixture resources and scoped credentials are retired;
the disabled 1Password entries remain for operator cleanup.

## Handoff to T01 and T04

T01 should use the pinned SDK oracle and the P02/P06 assertions above. T04
should adapt the interrupted PUT, lost-completion and expiry cases in
`tests/integration/r2-workerd.mjs`. Preserve the original upload receipt and
provider identity, hide incomplete state, require the guarded transition and
check terminal replay. Repeat these cases against the hosted reconciliation
workflow; local Core execution does not establish hosted workflow behavior.

The recorded mid-transfer check demonstrates bytes accepted by the client
socket before interruption. The local control demonstrates server receipt;
the R2 service does not expose a separate partial-body receipt.
