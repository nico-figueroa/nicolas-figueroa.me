// fit-jobs.mjs - Temporary SQL storage for asynchronous Fit assessments.
// A job holds the submitted text only until a background worker claims it and
// holds the generated report only until the browser collects it.

import { randomUUID } from "node:crypto";
import { getDatabaseClient } from "./sql.mjs";

export const FIT_JOB_EXPIRY_MINUTES = 15;
export const FIT_JOB_START_DEADLINE_SECONDS = 90;
export const FIT_JOB_RUN_DEADLINE_SECONDS = 330;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isFitJobId(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function parseResult(value) {
  if (value && typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return null;
}

export function createFitJobStore({ getClient = getDatabaseClient, newId = randomUUID } = {}) {
  async function purgeExpired(database) {
    await database.sql`
      DELETE FROM fit_job
       WHERE created_at < now() - make_interval(mins => ${FIT_JOB_EXPIRY_MINUTES})
    `;
  }

  return {
    async create(jobDescription) {
      const database = await getClient();
      await purgeExpired(database).catch(() => {});
      const jobId = newId();
      await database.sql`
        INSERT INTO fit_job (job_id, status, job_description)
        VALUES (${jobId}, 'queued', ${jobDescription})
      `;
      return jobId;
    },

    // Atomically moves a queued job to running and erases its stored text, so
    // duplicate triggers and platform retries cannot process it twice.
    async claim(jobId) {
      if (!isFitJobId(jobId)) return null;
      const database = await getClient();
      const rows = await database.sql`
        WITH claimed AS (
          SELECT job_id, job_description
            FROM fit_job
           WHERE job_id = ${jobId}
             AND status = 'queued'
             AND created_at >= now() - make_interval(secs => ${FIT_JOB_START_DEADLINE_SECONDS})
             FOR UPDATE
        )
        UPDATE fit_job
           SET status = 'running', job_description = NULL, started_at = now()
          FROM claimed
         WHERE fit_job.job_id = claimed.job_id
        RETURNING claimed.job_description AS "JobDescription"
      `;
      const text = rows[0]?.JobDescription;
      return typeof text === "string" && text ? text : null;
    },

    async complete(jobId, result) {
      const database = await getClient();
      await database.sql`
        UPDATE fit_job
           SET status = 'complete', result = ${JSON.stringify(result)}::jsonb, completed_at = now()
         WHERE job_id = ${jobId} AND status = 'running'
      `;
    },

    async fail(jobId, message, status) {
      const database = await getClient();
      await database.sql`
        UPDATE fit_job
           SET status = 'failed', error_message = ${String(message).slice(0, 300)},
               error_status = ${status}, completed_at = now()
         WHERE job_id = ${jobId} AND status IN ('queued', 'running')
      `;
    },

    // Returns { state: "pending" } while work continues. Finished, stalled, or
    // expired jobs are deleted in the same statement that reads them.
    async collect(jobId) {
      if (!isFitJobId(jobId)) return { state: "missing" };
      const database = await getClient();
      const rows = await database.sql`
        DELETE FROM fit_job
         WHERE job_id = ${jobId}
           AND (
             status IN ('complete', 'failed')
             OR (status = 'queued'
                 AND created_at < now() - make_interval(secs => ${FIT_JOB_START_DEADLINE_SECONDS}))
             OR (status = 'running'
                 AND started_at < now() - make_interval(secs => ${FIT_JOB_RUN_DEADLINE_SECONDS}))
           )
        RETURNING status AS "Status", result AS "Result",
                  error_message AS "ErrorMessage", error_status AS "ErrorStatus"
      `;
      const row = rows[0];
      if (row?.Status === "complete") {
        const result = parseResult(row.Result);
        return result ? { state: "complete", result } : { state: "stalled" };
      }
      if (row?.Status === "failed") {
        return {
          state: "failed",
          error: row.ErrorMessage || "Fit analysis failed. Please try again.",
          status: Number(row.ErrorStatus) || 500,
        };
      }
      if (row) return { state: "stalled" };
      const pending = await database.sql`
        SELECT 1 AS "Pending" FROM fit_job WHERE job_id = ${jobId}
      `;
      return pending.length ? { state: "pending" } : { state: "missing" };
    },

    async purgeExpired() {
      const database = await getClient();
      await purgeExpired(database);
    },
  };
}
