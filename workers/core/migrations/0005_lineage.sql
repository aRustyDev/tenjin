-- Lineage data belongs to the experiment of its source run.
CREATE TABLE logged_models (
  model_id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES experiments(experiment_id),
  source_run_id TEXT NOT NULL REFERENCES runs(run_id),
  name TEXT NOT NULL,
  directory TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE run_dataset_inputs (
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  digest TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY(run_id, digest)
);
CREATE TABLE run_model_outputs (
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  model_id TEXT NOT NULL REFERENCES logged_models(model_id),
  step INTEGER NOT NULL,
  PRIMARY KEY(run_id, model_id, step)
);

ALTER TABLE model_versions ADD COLUMN model_id TEXT REFERENCES logged_models(model_id);
