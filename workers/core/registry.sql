-- P06 adds new tables to the tracking and artifact schema. No ambient model access.
CREATE TABLE model_permissions (
  credential_id TEXT NOT NULL REFERENCES credentials(id),
  name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('read', 'write')),
  PRIMARY KEY (credential_id, name, action)
);
CREATE TABLE registered_models (
  name TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE model_versions (
  name TEXT NOT NULL REFERENCES registered_models(name),
  version INTEGER NOT NULL CHECK (version > 0),
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  source TEXT NOT NULL,
  directory TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (name, version)
);
CREATE TABLE model_aliases (
  name TEXT NOT NULL,
  alias TEXT NOT NULL,
  version INTEGER NOT NULL,
  PRIMARY KEY (name, alias),
  FOREIGN KEY (name, version) REFERENCES model_versions(name, version)
);
CREATE TABLE model_version_files (
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  path TEXT NOT NULL,
  upload_id TEXT NOT NULL REFERENCES artifact_uploads(upload_id) ON DELETE RESTRICT,
  PRIMARY KEY (name, version, path),
  FOREIGN KEY (name, version) REFERENCES model_versions(name, version)
);
CREATE INDEX model_file_pins ON model_version_files(upload_id);

-- Use the same latest-available ordering as run downloads. Allocation and the
-- entire membership snapshot commit in the same statement, including on D1.
CREATE TRIGGER pin_model_files AFTER INSERT ON model_versions BEGIN
  INSERT INTO model_version_files(name, version, path, upload_id)
    SELECT NEW.name, NEW.version, substr(path, length(NEW.directory) + 2), upload_id
    FROM artifact_uploads WHERE rowid IN (
      SELECT max(a.rowid) FROM artifact_uploads a JOIN runs r
        ON r.run_id = a.run_id AND r.experiment_id = a.experiment_id
      WHERE a.run_id = NEW.run_id AND a.state = 'available'
        AND substr(a.path, 1, length(NEW.directory) + 1) = NEW.directory || '/'
      GROUP BY a.path
    );
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM model_version_files WHERE name = NEW.name AND version = NEW.version
  ) THEN RAISE(ABORT, 'empty model source') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM model_version_files f
    WHERE f.name = NEW.name AND f.version = NEW.version AND (
      f.path = '' OR length(f.path) > 1024 OR instr(f.path, char(0)) > 0
      OR f.path GLOB '*[^a-zA-Z0-9_./-]*'
      OR f.path GLOB '/*' OR f.path GLOB '*//*' OR f.path GLOB '*/'
      OR '/' || f.path || '/' GLOB '*/../*' OR '/' || f.path || '/' GLOB '*/./*'
      OR EXISTS (SELECT 1 FROM model_version_files child
        WHERE child.name = f.name AND child.version = f.version
        AND substr(child.path, 1, length(f.path) + 1) = f.path || '/')
    )
  ) THEN RAISE(ABORT, 'invalid model directory') END;
END;
