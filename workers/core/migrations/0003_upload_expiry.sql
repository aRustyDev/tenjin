-- Existing uploads have no trustworthy deadline. Keep them out of automatic aborts.
ALTER TABLE artifact_uploads ADD COLUMN upload_expires_at INTEGER;
CREATE INDEX artifact_uploads_expiry ON artifact_uploads (experiment_id, state, upload_expires_at, upload_id);
