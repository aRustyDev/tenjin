# T02 private deployed Worker preparation

`scripts/t02-d1/deployed_config.py` generates private Gateway and Core Worker configurations from the same validated target and D1 identity receipt used by the existing runner. It creates no resources. The gateway references the named Core, and Core binds only the identified D1 database. Workers.dev and preview URLs are disabled, and logs and traces are enabled. A separate private remote service binding is needed to invoke the Gateway.

This is configuration preparation only. The existing binding witness executes Gateway and Core locally and cannot validate deployed Workers. The private caller, deployed fault injection, credential installation and revocation, infrastructure lifecycle, telemetry readback and independent teardown remain to be implemented and reviewed. Never run the local binding witness as evidence that these Worker configurations are deployed.

Before exercising SDK search, configure a fresh secret `SEARCH_CURSOR_KEY` for Core using the deployment's secret mechanism. The generated configuration deliberately contains no key. Validate its effective secret binding and denial behavior before use; otherwise search fails closed. Worker bundles and deployed observability have not been verified by these configuration tests.

The prior D1 operator credential was exposed and revoked. The audit query has returned 403. The approved trial requires independent audit disposition before hosted writes. Keep hosted webhooks and live R2 writes disabled. The proposed two-hour trial reserves its last thirty minutes for teardown and has a $5 ceiling.
