-- NULL retains the binding used by generations created before this migration.
ALTER TABLE artifact_uploads ADD COLUMN storage_profile TEXT CHECK (storage_profile IN ('model-weights', 'run-artifacts'));

-- External sources have no managed generations to snapshot.
ALTER TABLE model_versions ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'managed' CHECK (source_kind IN ('managed','external'));
DROP TRIGGER pin_model_files;
CREATE TRIGGER pin_model_files AFTER INSERT ON model_versions WHEN NEW.source_kind = 'managed' BEGIN
  -- A concurrent purge must not turn a directory snapshot into a partial one.
  SELECT CASE WHEN EXISTS (SELECT 1 FROM artifact_uploads a
    WHERE a.run_id=NEW.run_id AND a.state='purge-claimed'
      AND substr(a.path, 1, length(NEW.directory) + 1) = NEW.directory || '/')
    THEN RAISE(ABORT, 'source purge pending') END;
  INSERT INTO model_version_files(name, version, path, upload_id)
    SELECT NEW.name, NEW.version, substr(path, length(NEW.directory) + 2), upload_id
    FROM artifact_uploads WHERE state='available' AND rowid IN (
      SELECT max(a.rowid) FROM artifact_uploads a JOIN runs r
        ON r.run_id = a.run_id AND r.experiment_id = a.experiment_id
      WHERE a.run_id = NEW.run_id AND a.state IN ('available','purge-claimed','purged')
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

-- Presence confirms the tombstone-aware snapshot trigger is installed.
CREATE TABLE artifact_purge_safety (version INTEGER PRIMARY KEY CHECK (version = 1));
INSERT INTO artifact_purge_safety VALUES (1);
