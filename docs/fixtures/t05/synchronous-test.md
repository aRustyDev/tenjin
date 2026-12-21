# Local synchronous webhook test

## Opt-in SDK administration

With the pinned MLflow 3.18.0 interpreter in `PYTHON` and the Miniflare
entry point in `MINIFLARE_MODULE`, run `node tests/t05/local-webhook-admin.mjs`.
The harness starts a loopback-only Gateway with a private SDKAdmin binding,
a separate Core state Worker, fresh D1 and a synthetic receiver Worker.
With no binding the Gateway still rejects all six webhook routes. The
default route count excludes these six.

The stock client creates, gets, lists, updates, tests and soft-deletes
fixture configurations. Migration 0019 grants one scope per credential.
Read is mandatory, with separate write and test privileges. The final test
decision rechecks the credential, test grant and configuration revision.
Lists use signed, caller-bound offsets for static data. Concurrent changes
can move page boundaries. Public names and descriptions reject embedded
copies of the calling credential or synthetic key.
Reconfiguration or withdrawal before this decision prevents the effect.
The fixture covers a lost acknowledgement and a receiver that holds its reply past the deadline. Each records one ambiguous attempt without automatic retry. Withholding the synthetic key from an already configured signed webhook returns 503 without contacting the receiver. It
compares signed and unsigned request bodies to the pinned registered-model
example, checks the signature independently and returns a receiver 503 as
a test result. The receiver and D1 are disposed on exit.

The only destination is the private Worker bound to the literal fixture
address `https://receiver.invalid/tenjin-test`. No external fetch or redirect
is available. The only accepted signing key is the generated synthetic
fixture key. D1 holds its version reference. Omission on update preserves
the reference. Configuration status, including `ACTIVE`, is metadata in
this isolated store. No subscription, event, relay, replay, permit or
delivery is activated. Hosted destination approvals, secret provisioning
and rotation, transport integration and full upstream error parity remain open.

## Standalone Python adapter

Run `/path/to/pinned/python -B -m unittest discover -s fixtures/t05 -p 'test*.py'` with loopback sockets enabled. The synthetic SDK-admin boundary compares fixture credentials before delivery; it is not the Gateway, Access, an HTTP MLflow endpoint, or production authorization. Only explicit IPv4 loopback HTTP destinations are accepted.

The local test returns the MLflow 3.18 test-result fields. Captured pinned-server success results cover signed and unsigned subscriptions; the pinned delivery implementation defines success as HTTP status below 400 and returns the response body, including for 503. Local checks exercise these mappings, signatures, rejection before delivery, and an ambiguous timeout after one receiver effect with no automatic retry. Network failure text is deliberately synthetic and does not reproduce upstream exception details. This is not a stock SDK end-to-end or hosted transport qualification; HTTPS destination approval, real authentication, persistence, hosted delivery, R2, and full upstream error serialization remain untested.
