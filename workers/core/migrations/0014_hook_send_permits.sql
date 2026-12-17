-- Fixture-only send-start ledger. A permit is an immutable record of the
-- subscription policy at the instant this INSERT commits.
CREATE TABLE hook_send_permits (
  delivery_id TEXT NOT NULL REFERENCES hook_receipts(delivery_id),
  epoch INTEGER NOT NULL CHECK (epoch > 0),
  scope TEXT NOT NULL,
  event_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  PRIMARY KEY(delivery_id, epoch)
);
CREATE TRIGGER hook_send_permits_immutable BEFORE UPDATE ON hook_send_permits BEGIN
  SELECT RAISE(ABORT, 'immutable send permit');
END;
CREATE TRIGGER hook_send_permits_no_delete BEFORE DELETE ON hook_send_permits BEGIN
  SELECT RAISE(ABORT, 'immutable send permit');
END;
