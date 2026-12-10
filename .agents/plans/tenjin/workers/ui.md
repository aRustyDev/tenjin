# SSR UI Worker

**Exposure** · Public through Cloudflare Access.

Render the Registry and Experiments views, SSR search and settings. Serve static assets through the Assets binding. Validate Access assertions, enforce CSRF protections on browser mutations and pass verified identity to Metadata Core. No authoritative business state or direct D1, R2, Queue, Workflow or secret-vault bindings.

Bind to Core.Browser for metadata, Artifacts.BrowserTransfer for managed file access, Webhooks.BrowserAdmin for administrative operations, Export.Download for authorized exports and Assistant.Ask when enabled. Core authorization precedes privileged calls. Target services check a short-lived grant bound to actor, audience, operation and resource.

Healthy when request handling responds. Ready when Access validation and Core reads work. Render an unavailable state for an unavailable dependency, and avoid logging assertions, search strings, signed URLs or content.

Require a valid Access session and same-origin CSRF proof for every browser mutation, including settings, replay and export submission. Serve authorized SSR, hydration data, suggestions, cursors and downloads as private, no-store responses. Shared caching is limited to fingerprinted static assets. Bind cursors to actor scope and query and evaluate access before counts or suggestions. On session expiry require fresh sign-in and explicit resubmission of a pending mutation.

Show failures at the affected view or action. A failed export, webhook test or optional Assistant leaves authorized Registry and Experiments browsing available. Test both the search result and the HTML or hydration response for cross-user leakage.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flows F00, F01 and F07](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Further seam considerations

If a Search Projection is later selected, send scoped search requests through an authorized interface and display freshness where applicable. Core must reauthorize and hydrate results, and an authoritative path must serve requests that require fresher data. Conditional transfer or export splits retain the same browser authorization and short-lived grant requirements. [Further seam criteria](../PLAN.md#further-seam-decisions)

## Phase specifications

[PoC](../phase/00-poc/workers/ui.md) · [Prototype](../phase/01-prototype/workers/ui.md) · [MVP](../phase/02-mvp/workers/ui.md) · [Production](../phase/03-production/workers/ui.md)
