BEGIN;

CREATE TABLE daily_aggregate (
  aggregate_date date NOT NULL,
  metric varchar(40) NOT NULL CHECK (
    metric IN (
      'page_view',
      'ai_request',
      'resume_download_link_click',
      'feedback_up',
      'feedback_down'
    )
  ),
  module varchar(12) NOT NULL CHECK (module IN ('site', 'guide', 'fit', 'resume')),
  page_key varchar(64) NOT NULL DEFAULT '',
  total bigint NOT NULL CHECK (total >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_date, metric, module, page_key)
);

CREATE TABLE feedback_vote (
  vote_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  module varchar(8) NOT NULL CHECK (module IN ('guide', 'fit')),
  response_id uuid NOT NULL,
  vote varchar(4) NOT NULL CHECK (vote IN ('up', 'down')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (module, response_id)
);

CREATE TABLE behavior_change (
  change_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  module varchar(8) NOT NULL CHECK (module IN ('guide', 'fit')),
  change_kind varchar(12) NOT NULL CHECK (
    change_kind IN ('promote', 'revert', 'disable', 'enable')
  ),
  setting_key varchar(48) NOT NULL,
  previous_value varchar(48) NOT NULL,
  new_value varchar(48) NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE guide_vector_content (
  content_id varchar(160) PRIMARY KEY,
  title varchar(300) NOT NULL,
  source_uri varchar(500) NOT NULL,
  chunk_text text NOT NULL,
  content_sha256 char(64) NOT NULL,
  source_revision char(64) NOT NULL,
  embedding_model varchar(100) NOT NULL,
  embedding_dimension integer NOT NULL CHECK (embedding_dimension = 1536),
  embedding double precision[] NOT NULL,
  CHECK (cardinality(embedding) = 1536)
);

CREATE TABLE guide_adaptation (
  id smallint PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL,
  active_limit smallint NOT NULL CHECK (active_limit IN (3, 5)),
  policy_version integer NOT NULL CHECK (policy_version > 0),
  experiment_id uuid,
  experiment_start timestamptz,
  last_promotion_at timestamptz,
  corpus_generation bigint NOT NULL DEFAULT 0 CHECK (corpus_generation >= 0),
  CHECK (
    (experiment_id IS NULL AND experiment_start IS NULL)
    OR (experiment_id IS NOT NULL AND experiment_start IS NOT NULL)
  )
);

INSERT INTO guide_adaptation (id, enabled, active_limit, policy_version)
VALUES (1, false, 5, 1);

CREATE TABLE guide_experiment_totals (
  experiment_id uuid NOT NULL,
  arm char(1) NOT NULL CHECK (arm IN ('B', 'C')),
  half smallint NOT NULL CHECK (half IN (0, 1)),
  responses bigint NOT NULL CHECK (responses >= 0),
  experiment_start timestamptz NOT NULL,
  PRIMARY KEY (experiment_id, arm, half)
);

CREATE TABLE guide_vote_variant (
  module varchar(8) NOT NULL CHECK (module = 'guide'),
  response_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  arm char(1) NOT NULL CHECK (arm IN ('B', 'C')),
  half smallint NOT NULL CHECK (half IN (0, 1)),
  policy_version integer NOT NULL CHECK (policy_version > 0),
  PRIMARY KEY (module, response_id),
  FOREIGN KEY (module, response_id)
    REFERENCES feedback_vote (module, response_id) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION reset_guide_adaptation_after_corpus_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  previous_enabled boolean;
  previous_limit smallint;
BEGIN
  SELECT enabled, active_limit
    INTO previous_enabled, previous_limit
    FROM guide_adaptation
   WHERE id = 1
   FOR UPDATE;

  UPDATE guide_adaptation
     SET corpus_generation = corpus_generation + 1,
         enabled = false,
         active_limit = 5,
         experiment_id = NULL,
         experiment_start = NULL,
         policy_version = policy_version + 1
   WHERE id = 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guide policy is unavailable.';
  END IF;

  IF previous_limit = 3 THEN
    INSERT INTO behavior_change (
      module, change_kind, setting_key, previous_value, new_value
    ) VALUES (
      'guide', 'revert', 'guide_evidence_limit', '3', '5'
    );
  END IF;

  IF previous_enabled THEN
    INSERT INTO behavior_change (
      module, change_kind, setting_key, previous_value, new_value
    ) VALUES (
      'guide', 'disable', 'adaptation_enabled', 'enabled', 'disabled'
    );
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER guide_vector_content_changed
AFTER INSERT OR UPDATE OR DELETE ON guide_vector_content
FOR EACH STATEMENT
EXECUTE FUNCTION reset_guide_adaptation_after_corpus_change();

CREATE OR REPLACE FUNCTION prune_portfolio_records(batch_size integer DEFAULT 100)
RETURNS TABLE(deleted bigint, backlog boolean)
LANGUAGE plpgsql
AS $$
DECLARE
  removed bigint := 0;
  current_removed bigint;
  current_time timestamptz := now();
BEGIN
  IF batch_size < 1 OR batch_size > 100 THEN
    RAISE EXCEPTION 'Invalid retention batch size.';
  END IF;

  WITH stale AS (
    SELECT vote_id
      FROM feedback_vote
     WHERE created_at < current_time - interval '90 days'
     LIMIT batch_size
  )
  DELETE FROM feedback_vote
   WHERE vote_id IN (SELECT vote_id FROM stale);
  GET DIAGNOSTICS current_removed = ROW_COUNT;
  removed := removed + current_removed;

  WITH stale AS (
    SELECT experiment_id, arm, half
      FROM guide_experiment_totals
     WHERE experiment_start < current_time - interval '90 days'
     LIMIT batch_size
  )
  DELETE FROM guide_experiment_totals
   WHERE (experiment_id, arm, half) IN (
     SELECT experiment_id, arm, half FROM stale
   );
  GET DIAGNOSTICS current_removed = ROW_COUNT;
  removed := removed + current_removed;

  WITH stale AS (
    SELECT aggregate_date, metric, module, page_key
      FROM daily_aggregate
     WHERE aggregate_date < (current_time::date - interval '12 months')::date
     LIMIT batch_size
  )
  DELETE FROM daily_aggregate
   WHERE (aggregate_date, metric, module, page_key) IN (
     SELECT aggregate_date, metric, module, page_key FROM stale
   );
  GET DIAGNOSTICS current_removed = ROW_COUNT;
  removed := removed + current_removed;

  WITH stale AS (
    SELECT change_id
      FROM behavior_change
     WHERE changed_at < current_time - interval '12 months'
     LIMIT batch_size
  )
  DELETE FROM behavior_change
   WHERE change_id IN (SELECT change_id FROM stale);
  GET DIAGNOSTICS current_removed = ROW_COUNT;
  removed := removed + current_removed;

  RETURN QUERY
  SELECT
    removed,
    EXISTS (SELECT 1 FROM feedback_vote WHERE created_at < current_time - interval '90 days')
      OR EXISTS (
        SELECT 1 FROM guide_experiment_totals
         WHERE experiment_start < current_time - interval '90 days'
      )
      OR EXISTS (
        SELECT 1 FROM daily_aggregate
         WHERE aggregate_date < (current_time::date - interval '12 months')::date
      )
      OR EXISTS (
        SELECT 1 FROM behavior_change
         WHERE changed_at < current_time - interval '12 months'
      );
END;
$$;

COMMIT;
