-- Preserve the two-column experiment insert used by older tracking fixtures.
-- Historical creation times are unknown. Sort them before new timestamps.
CREATE UNIQUE INDEX experiment_unique_name ON experiments(name);
CREATE TABLE experiment_lifecycle (
  experiment_id TEXT PRIMARY KEY REFERENCES experiments(experiment_id) ON DELETE CASCADE,
  lifecycle_stage TEXT NOT NULL DEFAULT 'active' CHECK (lifecycle_stage IN ('active','deleted')),
  creation_time INTEGER NOT NULL,
  last_update_time INTEGER NOT NULL
);
INSERT INTO experiment_lifecycle SELECT experiment_id,'active',0,0 FROM experiments;
CREATE TRIGGER experiment_created_state AFTER INSERT ON experiments BEGIN
  INSERT INTO experiment_lifecycle VALUES
    (NEW.experiment_id,'active',CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
CREATE TRIGGER experiment_name_updated AFTER UPDATE OF name ON experiments BEGIN
  UPDATE experiment_creation SET name=NEW.name WHERE experiment_id=NEW.experiment_id;
  UPDATE experiment_lifecycle SET last_update_time=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE experiment_id=NEW.experiment_id;
  DELETE FROM tracking_search WHERE entity='experiment' AND entity_id=NEW.experiment_id;
  INSERT INTO tracking_search VALUES ('experiment',NEW.experiment_id,NEW.name);
END;
CREATE TRIGGER experiment_stage_updated AFTER UPDATE OF lifecycle_stage ON experiment_lifecycle BEGIN
  DELETE FROM tracking_search WHERE entity='experiment' AND entity_id=NEW.experiment_id;
  INSERT INTO tracking_search SELECT 'experiment',experiment_id,name FROM experiments
    WHERE experiment_id=NEW.experiment_id AND NEW.lifecycle_stage='active';
END;
CREATE TRIGGER active_experiment_run BEFORE INSERT ON runs BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM experiment_lifecycle
    WHERE experiment_id=NEW.experiment_id AND lifecycle_stage='active')
    THEN RAISE(ABORT,'inactive experiment') END;
END;
CREATE TRIGGER active_experiment_tag BEFORE INSERT ON experiment_tags BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM experiment_lifecycle
    WHERE experiment_id=NEW.experiment_id AND lifecycle_stage='active')
    THEN RAISE(ABORT,'inactive experiment') END;
END;
