CREATE TABLE experiment_creators (credential_id TEXT PRIMARY KEY);
CREATE TABLE experiment_creation (experiment_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, credential_id TEXT NOT NULL);
CREATE TRIGGER experiment_creation_apply AFTER INSERT ON experiment_creation BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM experiments WHERE name=NEW.name) THEN RAISE(ABORT, 'experiment name exists') END;
  INSERT INTO experiments VALUES (NEW.experiment_id, NEW.name);
  INSERT INTO permissions VALUES (NEW.credential_id, NEW.experiment_id, 'read');
  INSERT INTO permissions VALUES (NEW.credential_id, NEW.experiment_id, 'write');
END;
CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL, user_id TEXT NOT NULL, start_time INTEGER NOT NULL, run_name TEXT NOT NULL);
CREATE TABLE run_params (run_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(run_id,key));
CREATE TABLE run_tags (run_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(run_id,key));
CREATE TABLE run_metrics (run_id TEXT NOT NULL, key TEXT NOT NULL, value REAL NOT NULL, timestamp INTEGER NOT NULL, step INTEGER NOT NULL);
