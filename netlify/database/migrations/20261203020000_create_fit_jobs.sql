BEGIN;

-- Short-lived work queue for Fit assessments. The job description is cleared
-- when the background worker claims the job, and the row is deleted as soon as
-- the result is delivered. Undelivered rows expire after 15 minutes.
CREATE TABLE fit_job (
  job_id uuid PRIMARY KEY,
  status varchar(8) NOT NULL CHECK (status IN ('queued', 'running', 'complete', 'failed')),
  job_description text NULL CHECK (job_description IS NULL OR length(job_description) <= 12000),
  result jsonb NULL,
  error_message varchar(300) NULL,
  error_status smallint NULL CHECK (error_status IS NULL OR error_status BETWEEN 400 AND 599),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NULL,
  completed_at timestamptz NULL,
  CHECK (status = 'queued' OR job_description IS NULL)
);

CREATE INDEX fit_job_created_at ON fit_job (created_at);

COMMIT;
