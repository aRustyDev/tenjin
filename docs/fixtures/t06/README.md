# T06 local export preparation

Run `node --test tests/t06/local-workflow.test.mjs`. The deterministic in-memory fixture exercises duplicate admission, recovery after a chunk interruption and a failure before the ready write. It checks immutable object digests, denied downloads, and authorization loss between pages. Fixture state disappears with the process.

This is a local algorithm and interface fixture. It does not implement durable job creation, atomic scheduling or immutable object creation, real Workflow checkpoints, R2 storage, browser download streaming, or deployed authorization. It cannot prove exclusion of concurrent modification between verification and publication. Those remain open for T06 and its hosted observability gate. The fixture deliberately returns only metadata from `runExport`; the local download helper buffers bounded synthetic bytes and is not a production streaming implementation. Keep hosted webhooks and live R2 writes disabled. Retire this fixture when the real interfaces and equivalent fault tests supersede it.

An interruption between writing a chunk and its metadata can strand the chunk if the source page changes. The fixture stops on an integrity mismatch in that case. Atomic chunk and metadata recovery remains open.
