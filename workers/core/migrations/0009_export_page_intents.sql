-- Page envelopes survive lease takeover until the corresponding export is retired.
CREATE TABLE export_page_intents (
  job_id TEXT NOT NULL REFERENCES export_jobs(id),
  ordinal INTEGER NOT NULL,
  envelope_json TEXT NOT NULL,
  PRIMARY KEY (job_id, ordinal)
);
