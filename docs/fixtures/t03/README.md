# T03 local search preparation

The local Gateway exposes a scoped Registry search. The stock MLflow 3.18 client default and unfiltered calls return currently authorized models. A signed cursor is tied to the caller, filter and page size, and every page rechecks grants. Search fails closed without a server-held 32-byte hex signing key. Local tests inject an ephemeral synthetic key. Unsupported filters and sorts return invalid-parameter responses. The default MLflow non-prompt predicate is valid only while model tags are unsupported; add real tag filtering before enabling model tags.

`tests/t02-d1/scoped-search.mjs` exercises the stock client, revoked and withdrawn grants, pagination and the concurrent duplicate and outbox protections inherited from T02. Run with the same local Miniflare and Python setup as the T02 fixture. It does not connect remote D1, R2 or webhooks.

`workers/ui/local-search.mjs` is an isolated SSR fixture using a trusted synthetic AUTH binding and Core. Run `node --test tests/t03/ui.test.mjs`. It escapes model names, prohibits browser mutations, and marks responses private and non-cacheable. It is not configured for deployment, does not validate Cloudflare Access assertions, and is not an implementation of the production browser authentication contract.

T03 remains open. Run-search FTS and tag filtering, query-bound counts and suggestions, browser hydration, CSRF-protected supported writes, attachment download with the shared T04 report, a real Access verifier, deployed observability, and full pinned MLflow search and sorting parity require further work. Local results do not qualify hosted behavior.
