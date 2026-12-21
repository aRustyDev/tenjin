-- Retain the original run and logged model insert shapes for older fixtures.
-- Parent deletion is projected, so restoring it preserves individual deletions.
CREATE TABLE run_lifecycle (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK(status IN ('RUNNING','SCHEDULED','FINISHED','FAILED','KILLED')),
  end_time INTEGER,
  lifecycle_stage TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle_stage IN ('active','deleted'))
);
INSERT INTO run_lifecycle(run_id) SELECT run_id FROM runs;
CREATE TRIGGER run_created_state AFTER INSERT ON runs BEGIN
  INSERT INTO run_lifecycle(run_id) VALUES(NEW.run_id);
END;
CREATE VIEW runs_with_state AS
  SELECT r.*,l.status,l.end_time,e.lifecycle_stage AS experiment_stage,
    CASE WHEN e.lifecycle_stage='deleted' THEN 'deleted' ELSE l.lifecycle_stage END AS lifecycle_stage
  FROM runs r JOIN run_lifecycle l ON l.run_id=r.run_id
  JOIN experiment_lifecycle e ON e.experiment_id=r.experiment_id;
CREATE TRIGGER run_name_projection AFTER UPDATE OF run_name ON runs BEGIN
  UPDATE tracking_search SET content=NEW.run_name WHERE entity='run' AND entity_id=NEW.run_id;
  INSERT INTO run_tags(run_id,key,value) VALUES (NEW.run_id,'mlflow.runName',NEW.run_name)
    ON CONFLICT(run_id,key) DO UPDATE SET value=excluded.value WHERE run_tags.value<>excluded.value;
END;
-- SDK set-tag and log-batch also rename a run. The inequality predicates
-- stop the reverse projection without a second write to the FTS tag row.
CREATE TRIGGER run_name_from_tag_insert AFTER INSERT ON run_tags
WHEN NEW.key='mlflow.runName' BEGIN
  UPDATE runs SET run_name=NEW.value WHERE run_id=NEW.run_id AND run_name<>NEW.value;
END;
CREATE TRIGGER run_name_from_tag_update AFTER UPDATE OF value ON run_tags
WHEN NEW.key='mlflow.runName' BEGIN
  UPDATE runs SET run_name=NEW.value WHERE run_id=NEW.run_id AND run_name<>NEW.value;
END;
CREATE TRIGGER run_tag_removed AFTER DELETE ON run_tags BEGIN
  DELETE FROM tracking_search WHERE entity='tag' AND entity_id=OLD.run_id AND content=OLD.key || ' ' || OLD.value;
END;
CREATE TRIGGER version_source_active BEFORE INSERT ON model_versions BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM runs_with_state
    WHERE run_id=NEW.run_id AND lifecycle_stage='active')
    THEN RAISE(ABORT,'source run deleted') END;
END;

-- Run update returns metadata. One authorized snapshot must cover both
-- projections and their response, even at the credential expiry boundary.
CREATE TABLE run_update (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
  experiment_id TEXT NOT NULL, user_id TEXT NOT NULL, start_time INTEGER NOT NULL,
  run_name TEXT NOT NULL, status TEXT NOT NULL, end_time INTEGER, lifecycle_stage TEXT NOT NULL
);
CREATE TRIGGER apply_run_update AFTER INSERT ON run_update BEGIN
  UPDATE run_lifecycle SET status=NEW.status,end_time=NEW.end_time WHERE run_id=NEW.run_id;
  UPDATE runs SET run_name=NEW.run_name WHERE run_id=NEW.run_id AND run_name<>NEW.run_name;
  DELETE FROM run_update WHERE run_id=NEW.run_id;
END;

-- The command row lives only for the duration of this statement. A parameter
-- conflict aborts the entire write, including metric and FTS projections.
CREATE TABLE run_batch (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
  params TEXT NOT NULL, tags TEXT NOT NULL, metrics TEXT NOT NULL
);
CREATE TRIGGER apply_run_batch AFTER INSERT ON run_batch BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM json_each(NEW.params) j JOIN run_params p
    ON p.run_id=NEW.run_id AND p.key=json_extract(j.value,'$.key')
    WHERE p.value<>json_extract(j.value,'$.value'))
    THEN RAISE(ABORT,'immutable parameter') END;
  INSERT INTO run_params SELECT NEW.run_id,json_extract(value,'$.key'),json_extract(value,'$.value')
    FROM json_each(NEW.params) WHERE true ON CONFLICT DO NOTHING;
  INSERT INTO run_tags SELECT NEW.run_id,json_extract(value,'$.key'),json_extract(value,'$.value')
    FROM json_each(NEW.tags) WHERE true ON CONFLICT(run_id,key) DO UPDATE SET value=excluded.value;
  INSERT INTO run_metrics
    SELECT DISTINCT NEW.run_id,json_extract(j.value,'$.key'),json_extract(j.value,'$.value'),
      json_extract(j.value,'$.timestamp'),json_extract(j.value,'$.step')
    FROM json_each(NEW.metrics) j WHERE NOT EXISTS (
      SELECT 1 FROM run_metrics m WHERE m.run_id=NEW.run_id AND m.key=json_extract(j.value,'$.key')
        AND m.value=json_extract(j.value,'$.value') AND m.timestamp=json_extract(j.value,'$.timestamp')
        AND m.step=json_extract(j.value,'$.step'));
  DELETE FROM run_batch WHERE run_id=NEW.run_id;
END;

CREATE TABLE logged_model_state (
  model_id TEXT PRIMARY KEY REFERENCES logged_models(model_id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'LOGGED_MODEL_PENDING' CHECK(status IN ('LOGGED_MODEL_PENDING','LOGGED_MODEL_READY','LOGGED_MODEL_UPLOAD_FAILED')),
  updated_at INTEGER NOT NULL,
  lifecycle_stage TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle_stage IN ('active','deleted')),
  model_type TEXT,
  params TEXT NOT NULL DEFAULT '{}',
  tags TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO logged_model_state(model_id,updated_at) SELECT model_id,created_at FROM logged_models;
CREATE TRIGGER logged_model_created AFTER INSERT ON logged_models BEGIN
  INSERT INTO logged_model_state(model_id,updated_at) VALUES(NEW.model_id,NEW.created_at);
END;
CREATE TRIGGER logged_model_delete BEFORE UPDATE OF lifecycle_stage ON logged_model_state
WHEN NEW.lifecycle_stage='deleted' BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM model_versions WHERE model_id=OLD.model_id)
    THEN RAISE(ABORT,'logged model pinned') END;
END;
CREATE TRIGGER version_model_active BEFORE INSERT ON model_versions
WHEN NEW.model_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM logged_model_state s JOIN logged_models m USING(model_id)
    WHERE m.model_id=NEW.model_id AND m.source_run_id=NEW.run_id AND s.lifecycle_stage='active')
    THEN RAISE(ABORT,'source run deleted') END;
END;
CREATE TRIGGER output_model_active BEFORE INSERT ON run_model_outputs BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM logged_model_state
    WHERE model_id=NEW.model_id AND lifecycle_stage='active')
    THEN RAISE(ABORT,'inactive logged model') END;
END;
