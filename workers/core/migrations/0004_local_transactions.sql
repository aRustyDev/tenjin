-- Local T02 preparation. Apply only after tracking.sql and registry.sql.
-- No relay, sender, or network destination is configured by this migration.
ALTER TABLE registered_models ADD COLUMN actor_id TEXT;
ALTER TABLE model_versions ADD COLUMN actor_id TEXT;
ALTER TABLE model_aliases ADD COLUMN actor_id TEXT;
CREATE TABLE registry_audit (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER,
  alias TEXT
);
CREATE VIRTUAL TABLE registry_search USING fts5(name, aliases);
INSERT INTO registry_search(name,aliases)
  SELECT name,coalesce((SELECT group_concat(alias,' ') FROM model_aliases WHERE model_aliases.name=registered_models.name),'') FROM registered_models;
CREATE TABLE webhook_subscriptions (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  PRIMARY KEY (id, revision)
);
CREATE TABLE registry_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE webhook_deliveries (
  event_id TEXT NOT NULL REFERENCES registry_events(id),
  subscription_id TEXT NOT NULL,
  subscription_revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state = 'pending'),
  PRIMARY KEY(event_id, subscription_id, subscription_revision),
  FOREIGN KEY(subscription_id, subscription_revision) REFERENCES webhook_subscriptions(id, revision)
);
CREATE TRIGGER event_deliveries AFTER INSERT ON registry_events BEGIN
  INSERT INTO webhook_deliveries(event_id,subscription_id,subscription_revision,state)
    SELECT NEW.id,id,revision,'pending' FROM webhook_subscriptions s
    WHERE s.enabled=1 AND s.event_type=NEW.event_type AND s.revision=(
      SELECT max(revision) FROM webhook_subscriptions WHERE id=s.id);
END;
CREATE TRIGGER registry_model_created AFTER INSERT ON registered_models BEGIN
  INSERT INTO registry_search(name,aliases) VALUES (NEW.name,'');
  INSERT INTO registry_audit VALUES (lower(hex(randomblob(16))),NEW.actor_id,'registered_model.created',NEW.name,NULL,NULL);
  INSERT INTO registry_events VALUES (lower(hex(randomblob(16))), 'registered_model.created', json_object('name',NEW.name));
END;
CREATE TRIGGER registry_version_created AFTER INSERT ON model_versions BEGIN
  INSERT INTO registry_audit VALUES (lower(hex(randomblob(16))),NEW.actor_id,'model_version.created',NEW.name,NEW.version,NULL);
  INSERT INTO registry_events VALUES (lower(hex(randomblob(16))), 'model_version.created',
    json_object('name',NEW.name,'version',CAST(NEW.version AS TEXT),'source',NEW.source,'run_id',NEW.run_id));
END;
CREATE TRIGGER registry_alias_created AFTER INSERT ON model_aliases BEGIN
  INSERT INTO registry_audit VALUES (lower(hex(randomblob(16))),NEW.actor_id,'model_version_alias.created',NEW.name,NEW.version,NEW.alias);
  UPDATE registry_search SET aliases=(SELECT group_concat(alias,' ') FROM model_aliases WHERE name=NEW.name) WHERE name=NEW.name;
  INSERT INTO registry_events VALUES (lower(hex(randomblob(16))), 'model_version_alias.created',
    json_object('name',NEW.name,'alias',NEW.alias,'version',CAST(NEW.version AS TEXT)));
END;
CREATE TRIGGER registry_alias_changed AFTER UPDATE OF version ON model_aliases BEGIN
  INSERT INTO registry_audit VALUES (lower(hex(randomblob(16))),NEW.actor_id,'model_version_alias.created',NEW.name,NEW.version,NEW.alias);
  INSERT INTO registry_events VALUES (lower(hex(randomblob(16))), 'model_version_alias.created',
    json_object('name',NEW.name,'alias',NEW.alias,'version',CAST(NEW.version AS TEXT)));
END;

-- Tracking projections are updated inside the same statement as the source.
CREATE VIRTUAL TABLE tracking_search USING fts5(entity, entity_id UNINDEXED, content);
INSERT INTO tracking_search SELECT 'experiment',experiment_id,name FROM experiments;
INSERT INTO tracking_search SELECT 'run',run_id,run_name FROM runs;
INSERT INTO tracking_search SELECT 'tag',run_id,key || ' ' || value FROM run_tags;
CREATE TRIGGER tracking_experiment_created AFTER INSERT ON experiments BEGIN
  INSERT INTO tracking_search VALUES ('experiment',NEW.experiment_id,NEW.name);
END;
CREATE TRIGGER tracking_run_created AFTER INSERT ON runs BEGIN
  INSERT INTO tracking_search VALUES ('run',NEW.run_id,NEW.run_name);
END;
CREATE TRIGGER tracking_tag_created AFTER INSERT ON run_tags BEGIN
  INSERT INTO tracking_search VALUES ('tag',NEW.run_id,NEW.key || ' ' || NEW.value);
END;
CREATE TRIGGER tracking_tag_updated AFTER UPDATE OF value ON run_tags BEGIN
  DELETE FROM tracking_search WHERE entity='tag' AND entity_id=OLD.run_id AND content=OLD.key || ' ' || OLD.value;
  INSERT INTO tracking_search VALUES ('tag',NEW.run_id,NEW.key || ' ' || NEW.value);
END;
