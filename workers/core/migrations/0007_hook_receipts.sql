-- Records created after this migration receive transactionally committed
-- snapshots. Historical events deliberately receive no invented timestamp.
CREATE TABLE hook_event_snapshots (
  event_id TEXT PRIMARY KEY REFERENCES registry_events(id),
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE TRIGGER hook_capture_event AFTER INSERT ON registry_events BEGIN
  INSERT INTO hook_event_snapshots VALUES (NEW.id, NEW.event_type, NEW.payload,
    strftime('%Y-%m-%dT%H:%M:%f+00:00','now'));
END;
CREATE TRIGGER hook_snapshot_immutable BEFORE UPDATE ON hook_event_snapshots BEGIN
  SELECT RAISE(ABORT, 'immutable event snapshot');
END;
CREATE TRIGGER hook_snapshot_no_delete BEFORE DELETE ON hook_event_snapshots BEGIN
  SELECT RAISE(ABORT, 'immutable event snapshot');
END;
CREATE TABLE hook_receipts (
  delivery_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES hook_event_snapshots(event_id),
  subscription_id TEXT NOT NULL,
  subscription_revision INTEGER NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  dispatch INTEGER NOT NULL DEFAULT 0 CHECK (dispatch IN (0,1)),
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','success','failed','exhausted','suppressed')),
  fence INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  UNIQUE(event_id, subscription_id, subscription_revision, generation)
);
