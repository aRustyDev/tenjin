CREATE TABLE export_jobs (
  id TEXT PRIMARY KEY,
  principal TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','running','ready')),
  fence INTEGER NOT NULL DEFAULT 0,
  claim_owner TEXT,
  claim_expires INTEGER,
  manifest_json TEXT,
  UNIQUE(principal, request_id)
);
CREATE TABLE export_chunks (
  job_id TEXT NOT NULL REFERENCES export_jobs(id),
  ordinal INTEGER NOT NULL,
  receipt_json TEXT NOT NULL,
  PRIMARY KEY (job_id, ordinal)
);
CREATE TABLE export_run_sequences (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL UNIQUE
);
INSERT INTO export_run_sequences(run_id) SELECT run_id FROM runs ORDER BY rowid;
CREATE TRIGGER export_sequence_insert AFTER INSERT ON runs BEGIN
  INSERT INTO export_run_sequences(run_id) VALUES (NEW.run_id);
END;
CREATE TRIGGER export_sequence_delete AFTER DELETE ON runs BEGIN
  DELETE FROM export_run_sequences WHERE run_id=OLD.run_id;
END;
CREATE TRIGGER export_sequence_update AFTER UPDATE OF run_id ON runs WHEN OLD.run_id<>NEW.run_id BEGIN
  DELETE FROM export_run_sequences WHERE run_id=OLD.run_id;
  INSERT INTO export_run_sequences(run_id) VALUES (NEW.run_id);
END;
