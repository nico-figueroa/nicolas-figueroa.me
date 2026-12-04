BEGIN;

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
      FROM pg_constraint AS con
      JOIN pg_attribute AS att
        ON att.attrelid = con.conrelid
       AND att.attnum = ANY (con.conkey)
     WHERE con.conrelid = 'daily_aggregate'::regclass
       AND con.contype = 'c'
       AND att.attname = 'metric'
  LOOP
    EXECUTE format('ALTER TABLE daily_aggregate DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END;
$$;

ALTER TABLE daily_aggregate
  ADD CONSTRAINT daily_aggregate_metric_check CHECK (
    metric IN (
      'page_view',
      'ai_request',
      'resume_download_link_click',
      'link_click',
      'feedback_up',
      'feedback_down'
    )
  );

COMMIT;
