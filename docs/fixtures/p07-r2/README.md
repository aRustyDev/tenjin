# P07 R2 adapter fixture

The R2 storage handler is a **private service binding** behind the Transfer worker. Core must persist the `providerUploadId` from `create` before requesting `issue`, and pass it with subsequent multipart operations. Create attaches the Tenjin `uploadId` as R2 `write-id` metadata. Completion is conditional on an absent key, and `inspect` only reports a matching identity as complete. An absent object remains unknown because a completion can still be in flight. The recovery slice owns reservation, reconciliation, and authorization. Do not expose the handler publicly.

Install pinned packages with `npm ci`. Build and run the local Workers/S3 simulation with Wrangler 4.170.0 or newer and Miniflare from the same installation:

```sh
XDG_CONFIG_HOME=/tmp/tenjin-wrangler-config wrangler deploy --dry-run --outdir /tmp/tenjin-p07-r2-bundle --config tests/p07-r2/wrangler.jsonc
MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js P07_R2_BUNDLE=/tmp/tenjin-p07-r2-bundle/r2-storage.js node tests/p07-r2/local.mjs
```

The local fixture generates ephemeral credentials and storage, checks signed multipart transfer, identity, abort, tampering, expiry and direct read, then disposes both local Workers. It is not live R2 qualification. Use the existing P05/P07 SDK tests to verify authorization and gateway denial as well.

For a real witness, first verify a dedicated existing private bucket and an R2 **Object Read & Write** credential scoped to that bucket. Supply `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in a protected environment, then run `node tests/p07-r2/live.mjs`. Never place credentials or presigned URLs in evidence. The script writes one synthetic object under a random generation key, verifies direct read and expiry, then deletes and checks the completed object. On an uncertain result it reports the key and receipt for reconciliation and retains the upload or object. Inventory and resolve that hold before retirement. An ambiguous create may leave an upload without a known provider ID and must be found or left to the bucket's incomplete-upload lifecycle. This smoke test does not qualify tenant denial, stock SDK behavior, recovery or independent teardown.

The S3 SDK requires `nodejs_compat` and the XML builder alias shown in the local Wrangler config. Bind the storage handler only to Transfer and provision its credential as a Worker secret. Hosted webhooks are outside this fixture. See [R2 presigned URL documentation](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) and [R2 conditional multipart recovery](https://developers.cloudflare.com/r2/api/s3/conditional-operations/).
