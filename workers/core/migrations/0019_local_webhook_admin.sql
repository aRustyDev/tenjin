-- Private fixture configuration only. No link to subscriptions, event
-- projections, replay, send permits, or production credential material.
CREATE TABLE local_webhook_grants (
  credential_id TEXT PRIMARY KEY REFERENCES credentials(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL CHECK(length(scope_id)>0),
  can_read INTEGER NOT NULL CHECK(can_read IN (0,1)),
  can_write INTEGER NOT NULL CHECK(can_write IN (0,1)),
  can_test INTEGER NOT NULL CHECK(can_test IN (0,1))
);
CREATE TABLE local_webhook_configs (
  webhook_id TEXT PRIMARY KEY,
  scope_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  events TEXT NOT NULL CHECK(json_valid(events)),
  status TEXT NOT NULL CHECK(status IN ('ACTIVE','DISABLED')),
  key_ref TEXT CHECK(key_ref IS NULL OR key_ref='fixture-v1'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  creation_timestamp INTEGER NOT NULL,
  last_updated_timestamp INTEGER NOT NULL,
  deleted_timestamp INTEGER
);
CREATE INDEX local_webhook_page ON local_webhook_configs(scope_id,deleted_timestamp,creation_timestamp DESC,webhook_id);
