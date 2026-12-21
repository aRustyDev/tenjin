-- Local Prototype. Existing versions retain their original file pins and IDs.
ALTER TABLE registered_models ADD COLUMN description TEXT;
ALTER TABLE registered_models ADD COLUMN updated_at INTEGER;
ALTER TABLE registered_models ADD COLUMN tags TEXT NOT NULL DEFAULT '{}';
ALTER TABLE model_versions ADD COLUMN description TEXT;
ALTER TABLE model_versions ADD COLUMN updated_at INTEGER;
ALTER TABLE model_versions ADD COLUMN tags TEXT NOT NULL DEFAULT '{}';

-- Deleting a version cannot make its numeric download URI point at new bytes.
CREATE TABLE registry_version_floor (name TEXT PRIMARY KEY, last_version INTEGER NOT NULL);
INSERT INTO registry_version_floor SELECT name,max(version) FROM model_versions GROUP BY name;
CREATE TRIGGER registry_allocate AFTER INSERT ON model_versions BEGIN
  INSERT INTO registry_version_floor VALUES(NEW.name,NEW.version)
    ON CONFLICT(name) DO UPDATE SET last_version=max(last_version,excluded.last_version);
END;

-- Each command exists only within its INSERT. Source mutation, aliases, pins,
-- audit and event delivery all commit or roll back with that statement.
CREATE TABLE registry_command (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER,
  k TEXT,
  value TEXT,
  at INTEGER NOT NULL
);
CREATE TRIGGER registry_apply AFTER INSERT ON registry_command BEGIN
  SELECT RAISE(ABORT,'registry missing') WHERE NOT EXISTS
    (SELECT 1 FROM registered_models WHERE name=NEW.name);
  SELECT RAISE(ABORT,'registry missing') WHERE NEW.version IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM model_versions WHERE name=NEW.name AND version=NEW.version);
  -- A rename or model deletion changes every version. Refuse the entire
  -- operation if even one affected source is outside the caller's scope.
  SELECT RAISE(ABORT,'registry missing') WHERE EXISTS (
    SELECT 1 FROM model_versions v JOIN runs r ON r.run_id=v.run_id WHERE v.name=NEW.name
    AND (v.version=NEW.version OR NEW.action IN ('registered_model.renamed','registered_model.deleted')
      OR (NEW.action='model_version_alias.deleted' AND v.version=(
        SELECT version FROM model_aliases WHERE name=NEW.name AND alias=NEW.k)))
    AND NOT EXISTS (SELECT 1 FROM permissions p WHERE p.credential_id=NEW.actor
      AND p.experiment_id=r.experiment_id AND p.action='read')
  );
  SELECT RAISE(ABORT,'registry name occupied') WHERE NEW.action='registered_model.renamed'
    AND NEW.name<>NEW.value AND (EXISTS (SELECT 1 FROM registered_models WHERE name=NEW.value)
      OR EXISTS (SELECT 1 FROM registry_version_floor WHERE name=NEW.value));

  UPDATE registered_models SET description=NEW.value,updated_at=NEW.at
    WHERE name=NEW.name AND NEW.action='registered_model.updated';
  UPDATE model_versions SET description=NEW.value,updated_at=NEW.at
    WHERE name=NEW.name AND version=NEW.version AND NEW.action='model_version.updated';
  UPDATE registered_models SET tags=json_set(tags,'$."'||NEW.k||'"',NEW.value)
    WHERE name=NEW.name AND NEW.action='registered_model_tag.set';
  UPDATE registered_models SET tags=json_remove(tags,'$."'||NEW.k||'"')
    WHERE name=NEW.name AND NEW.action='registered_model_tag.deleted';
  UPDATE model_versions SET tags=json_set(tags,'$."'||NEW.k||'"',NEW.value)
    WHERE name=NEW.name AND version=NEW.version AND NEW.action='model_version_tag.set';
  UPDATE model_versions SET tags=json_remove(tags,'$."'||NEW.k||'"')
    WHERE name=NEW.name AND version=NEW.version AND NEW.action='model_version_tag.deleted';

  DELETE FROM model_aliases WHERE name=NEW.name AND
    ((NEW.action='model_version_alias.deleted' AND alias=NEW.k)
      OR (NEW.action='model_version.deleted' AND version=NEW.version)
      OR NEW.action='registered_model.deleted');
  DELETE FROM model_version_files WHERE name=NEW.name AND
    ((NEW.action='model_version.deleted' AND version=NEW.version) OR NEW.action='registered_model.deleted');
  DELETE FROM model_versions WHERE name=NEW.name AND
    ((NEW.action='model_version.deleted' AND version=NEW.version) OR NEW.action='registered_model.deleted');
  DELETE FROM registry_search WHERE name=NEW.name AND NEW.action='registered_model.deleted';
  DELETE FROM registered_models WHERE name=NEW.name AND NEW.action='registered_model.deleted';
  UPDATE registered_models SET updated_at=NEW.at WHERE name=NEW.name AND NEW.action='model_version.deleted';
  UPDATE registry_search SET aliases=coalesce((SELECT group_concat(alias,' ') FROM model_aliases
    WHERE name=NEW.name),'') WHERE name=NEW.name AND NEW.action IN ('model_version_alias.deleted','model_version.deleted');

  -- Foreign keys are checked at the end of this single outer statement.
  -- Keep name-based permissions separate. An actor must hold both grants.
  UPDATE registered_models SET name=NEW.value,updated_at=NEW.at
    WHERE name=NEW.name AND NEW.action='registered_model.renamed';
  UPDATE model_versions SET name=NEW.value,updated_at=NEW.at
    WHERE name=NEW.name AND NEW.action='registered_model.renamed';
  UPDATE model_aliases SET name=NEW.value WHERE name=NEW.name AND NEW.action='registered_model.renamed';
  UPDATE model_version_files SET name=NEW.value WHERE name=NEW.name AND NEW.action='registered_model.renamed';
  UPDATE registry_search SET name=NEW.value WHERE name=NEW.name AND NEW.action='registered_model.renamed';
  INSERT OR IGNORE INTO registry_version_floor SELECT NEW.value,last_version FROM registry_version_floor
    WHERE name=NEW.name AND NEW.action='registered_model.renamed';

  INSERT INTO registry_audit VALUES(NEW.id,NEW.actor,NEW.action,NEW.name,NEW.version,
    CASE WHEN NEW.action='model_version_alias.deleted' THEN NEW.k END);
  -- MLflow 3.18 emits version tag and alias events, not model tag events.
  INSERT INTO registry_events SELECT NEW.id,NEW.action,
    json_object('name',NEW.name,'version',CAST(NEW.version AS TEXT),'key',NEW.k,'value',NEW.value)
    WHERE NEW.action='model_version_tag.set';
  INSERT INTO registry_events SELECT NEW.id,NEW.action,
    json_object('name',NEW.name,'version',CAST(NEW.version AS TEXT),'key',NEW.k)
    WHERE NEW.action='model_version_tag.deleted';
  INSERT INTO registry_events SELECT NEW.id,NEW.action,json_object('name',NEW.name,'alias',NEW.k)
    WHERE NEW.action='model_version_alias.deleted';
  DELETE FROM registry_command WHERE id=NEW.id;
END;
