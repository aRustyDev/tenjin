CREATE TABLE artifact_uploads (
  upload_id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  path TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  num_parts INTEGER NOT NULL,
  state TEXT NOT NULL,
  parts TEXT,
  size INTEGER,
  UNIQUE (experiment_id, run_id, path, object_key)
);
CREATE INDEX artifact_uploads_lookup ON artifact_uploads (experiment_id, run_id, path, state);
