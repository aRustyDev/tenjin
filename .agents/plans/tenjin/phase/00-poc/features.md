# PoC feature cut

| Track | Stage behavior | Verification task and environment |
| --- | --- | --- |
| F-01 Tracking | Stock SDK creates experiment and run and logs representative params, metrics and tags. | P02 · Gateway and Core with the unchanged SDK |
| F-01 Registry | Register a managed model and load by version and alias. | P06 · Stock SDK load and immutable multi-file root |
| F-02 Managed artifacts | Direct empty and large uploads, interrupt and retry with stock SDK, reconcile original attempt. | P07/P03 · Isolated direct R2 transfer and receipt inspection |
| F-02 Storage profiles | Fixed isolated R2 test routing. Protect registered sources. | P05/P07 · One isolated managed bucket |
| F-03 UI and search | SDK browse and lookup, optional local UI fixture. | P02/P06 · SDK discovery and reads, optional UI fixture |
| F-04 Access and settings | Isolated scoped credential and out-of-scope denial. | P05 · Isolated scoped credential |
| F-05 Webhooks | Capture event and signature fixtures. | P01 · Signed and unsigned wire fixtures only |
| F-05 Exports | Execution deferred. | Deferred · No export job in the PoC |
| F-06 Assistant | Provider flows deferred. | Deferred · No provider or quota dependency |
| F-07 Operations | Record candidate, SDK version, environment, result and fixture cleanup. | P04 · Named candidate and redacted store evidence |

The [canonical matrix](../../FEATURES.md) supplies target and other stage cuts. [Tasks](tasks.md) supply dependencies and evidence.
