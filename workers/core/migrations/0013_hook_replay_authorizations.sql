-- Local fixture replay authorization. Inserting the authorization and its
-- projected receipt is one SQLite statement, including on crash/retry.
CREATE TABLE hook_replay_authorizations (
  delivery_id TEXT PRIMARY KEY,
  original_id TEXT NOT NULL REFERENCES hook_receipts(delivery_id),
  scope TEXT NOT NULL,
  command TEXT NOT NULL,
  event_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  UNIQUE(scope,original_id,command)
);
CREATE TRIGGER hook_replay_authorization_receipt AFTER INSERT ON hook_replay_authorizations BEGIN
  INSERT INTO hook_receipts(delivery_id,event_id,subscription_id,subscription_revision,generation,transport_scope)
  VALUES(NEW.delivery_id,NEW.event_id,NEW.subscription_id,NEW.revision,NEW.generation,NEW.scope);
END;
