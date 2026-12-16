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
