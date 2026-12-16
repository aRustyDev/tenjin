-- Require a drained upgrade: pre-intent workers may have written objects that
-- cannot be safely reconstructed after takeover. Apply transactionally.
CREATE TABLE export_intent_migration_guard (drained INTEGER NOT NULL CHECK(drained=1));
INSERT INTO export_intent_migration_guard SELECT CASE WHEN EXISTS (SELECT 1 FROM export_jobs WHERE status='running') THEN 0 ELSE 1 END;
DROP TABLE export_intent_migration_guard;
-- Page envelopes survive takeover only until their receipt is committed.
CREATE TABLE export_page_intents (
  job_id TEXT NOT NULL REFERENCES export_jobs(id),
  ordinal INTEGER NOT NULL,
  envelope_json TEXT NOT NULL,
  PRIMARY KEY (job_id, ordinal)
);

CREATE TABLE export_abandoned (job_id TEXT PRIMARY KEY REFERENCES export_jobs(id));
CREATE TRIGGER export_chunk_clear_intent AFTER INSERT ON export_chunks BEGIN
  DELETE FROM export_page_intents WHERE job_id=NEW.job_id AND ordinal=NEW.ordinal;
END;
CREATE TRIGGER export_abandon_clear_intents AFTER INSERT ON export_abandoned BEGIN
  UPDATE export_jobs SET claim_owner=NULL, claim_expires=NULL, fence=fence+1 WHERE id=NEW.job_id;
  DELETE FROM export_page_intents WHERE job_id=NEW.job_id;
END;
