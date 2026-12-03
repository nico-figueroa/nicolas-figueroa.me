BEGIN;

-- Fit runs synchronously and stores no job text or report (FR-07); this
-- removes the superseded temporary job table.
DROP TABLE IF EXISTS fit_job;

COMMIT;
