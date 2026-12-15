-- Apply to a database created with the earlier P07 artifact_uploads schema.
ALTER TABLE artifact_uploads ADD COLUMN provider_upload_id TEXT;
ALTER TABLE artifact_uploads ADD COLUMN claim_fence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifact_uploads ADD COLUMN claim_expires_at INTEGER;
