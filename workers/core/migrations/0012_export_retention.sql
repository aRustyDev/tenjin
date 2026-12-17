-- Existing jobs have no assumed retention deadline. A trusted policy must set
-- one explicitly; a claim lease is never a retention policy.
CREATE TABLE export_retention (
  job_id TEXT PRIMARY KEY REFERENCES export_jobs(id),
  abandon_after INTEGER NOT NULL CHECK(abandon_after >= 0)
);
CREATE INDEX export_retention_deadline ON export_retention(abandon_after, job_id);
-- A durable cursor rotates bounded recovery scans across repeated ticks.
CREATE TABLE export_recovery_cursor (
  principal TEXT PRIMARY KEY,
  last_job_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0
);
