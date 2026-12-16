-- NULL retains the binding used by generations created before this migration.
ALTER TABLE artifact_uploads ADD COLUMN storage_profile TEXT CHECK (storage_profile IN ('model-weights', 'run-artifacts'));
