CREATE TABLE credentials (id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, revoked INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL);
CREATE TABLE experiments (experiment_id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE permissions (credential_id TEXT NOT NULL, experiment_id TEXT NOT NULL, action TEXT NOT NULL, PRIMARY KEY (credential_id, experiment_id, action));
CREATE TABLE experiment_tags (experiment_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (experiment_id, key));
