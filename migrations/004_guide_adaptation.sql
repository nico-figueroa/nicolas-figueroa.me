/*
  Prepared only; never executed here. Requires migrations 001 and 003.
  Response counters are aggregate. Variant rows exist only for submitted votes.
  An explicit owner enable and a verified-quality configuration gate are required.
*/
SET XACT_ABORT ON;
BEGIN TRANSACTION;
DECLARE @MigrationLockResult int;
EXEC @MigrationLockResult = sys.sp_getapplock @Resource = N'portfolio-reviewed-migrations',
  @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 8000;
IF @MigrationLockResult < 0 THROW 51003, 'Migration lock unavailable.', 1;
IF OBJECT_ID(N'dbo.GuideAdaptation', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.GuideAdaptation (
    Id tinyint NOT NULL PRIMARY KEY CHECK (Id = 1),
    Enabled bit NOT NULL,
    ActiveLimit tinyint NOT NULL CHECK (ActiveLimit IN (3, 5)),
    PolicyVersion int NOT NULL CHECK (PolicyVersion > 0),
    ExperimentId uniqueidentifier NULL,
    ExperimentStart datetime2(0) NULL,
    LastPromotionAt datetime2(0) NULL,
    CorpusGeneration bigint NOT NULL DEFAULT (0) CHECK (CorpusGeneration >= 0),
    CHECK ((ExperimentId IS NULL AND ExperimentStart IS NULL)
        OR (ExperimentId IS NOT NULL AND ExperimentStart IS NOT NULL))
  );
  INSERT INTO dbo.GuideAdaptation (Id, Enabled, ActiveLimit, PolicyVersion)
    VALUES (1, 0, 5, 1);
END;
-- The trigger and policy lock serialize corpus changes with selection,
-- review and promotion. Deny corpus ALTER/TRUNCATE and trigger disabling to
-- writers; otherwise privileged bypasses cannot be detected.
EXEC(N'
CREATE OR ALTER TRIGGER dbo.GuideVectorContent_Changed
ON dbo.GuideVectorContent WITH EXECUTE AS OWNER AFTER INSERT, UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;
  IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
  DECLARE @old TABLE (Enabled bit, ActiveLimit tinyint);
  UPDATE dbo.GuideAdaptation
     SET CorpusGeneration = CorpusGeneration + 1,
         Enabled = 0, ActiveLimit = 5, ExperimentId = NULL, ExperimentStart = NULL,
         PolicyVersion = PolicyVersion + 1
  OUTPUT deleted.Enabled, deleted.ActiveLimit INTO @old
   WHERE Id = 1;
  IF @@ROWCOUNT <> 1 THROW 51000, ''Guide policy is unavailable.'', 1;
  INSERT INTO dbo.BehaviorChange (Module, ChangeKind, SettingKey, PreviousValue, NewValue, ChangedAt)
    SELECT ''guide'', ''revert'', ''guide_evidence_limit'', ''3'', ''5'', SYSUTCDATETIME()
      FROM @old WHERE ActiveLimit = 3;
  INSERT INTO dbo.BehaviorChange (Module, ChangeKind, SettingKey, PreviousValue, NewValue, ChangedAt)
    SELECT ''guide'', ''disable'', ''adaptation_enabled'', ''enabled'', ''disabled'', SYSUTCDATETIME()
      FROM @old WHERE Enabled = 1;
END;
');
IF OBJECT_ID(N'dbo.GuideExperimentTotals', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.GuideExperimentTotals (
    ExperimentId uniqueidentifier NOT NULL,
    Arm char(1) NOT NULL CHECK (Arm IN ('B', 'C')),
    Half tinyint NOT NULL CHECK (Half IN (0, 1)),
    Responses bigint NOT NULL CHECK (Responses >= 0),
    ExperimentStart datetime2(0) NOT NULL,
    PRIMARY KEY (ExperimentId, Arm, Half)
  );
END;
IF OBJECT_ID(N'dbo.GuideVoteVariant', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.GuideVoteVariant (
    Module varchar(8) NOT NULL CHECK (Module = 'guide'),
    ResponseId uniqueidentifier NOT NULL,
    ExperimentId uniqueidentifier NOT NULL,
    Arm char(1) NOT NULL CHECK (Arm IN ('B', 'C')),
    Half tinyint NOT NULL CHECK (Half IN (0, 1)),
    PolicyVersion int NOT NULL CHECK (PolicyVersion > 0),
    PRIMARY KEY (Module, ResponseId),
    FOREIGN KEY (Module, ResponseId) REFERENCES dbo.FeedbackVote (Module, ResponseId) ON DELETE CASCADE
  );
END;
IF OBJECT_ID(N'dbo.CK_BehaviorChange_Kind', N'C') IS NOT NULL
  ALTER TABLE dbo.BehaviorChange DROP CONSTRAINT CK_BehaviorChange_Kind;
ALTER TABLE dbo.BehaviorChange WITH CHECK ADD CONSTRAINT CK_BehaviorChange_Kind
  CHECK (ChangeKind IN ('promote', 'revert', 'disable', 'enable'));
EXEC(N'
CREATE OR ALTER PROCEDURE dbo.PrunePortfolioRecords @BatchSize int = 100
AS
BEGIN
  SET NOCOUNT ON;
  IF @BatchSize < 1 OR @BatchSize > 100 THROW 51001, ''Invalid retention batch size.'', 1;
  DECLARE @now datetime2(0) = SYSUTCDATETIME();
  DECLARE @deleted int = 0;
  DELETE TOP (@BatchSize) FROM dbo.FeedbackVote
    WHERE CreatedAt < DATEADD(day, -90, @now);
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.GuideExperimentTotals
    WHERE ExperimentStart < DATEADD(day, -90, @now);
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.ExperimentAssignment
    WHERE AssignedAt < DATEADD(day, -90, @now);
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.DailyAggregate
    WHERE AggregateDate < DATEADD(month, -12, CONVERT(date, @now));
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.BehaviorChange
    WHERE ChangedAt < DATEADD(month, -12, @now);
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.OwnerSecurityEvent
    WHERE CreatedAt < DATEADD(day, -30, @now);
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.OwnerMfaChallenge
    WHERE ExpiresAt <= @now OR CreatedAt < DATEADD(day, -1, @now);
  SET @deleted += @@ROWCOUNT;
  DELETE TOP (@BatchSize) FROM dbo.OwnerSession
    WHERE RevokedAt IS NOT NULL
       OR LastSeenAt <= DATEADD(minute, -15, @now)
       OR AbsoluteExpiresAt <= @now;
  SET @deleted += @@ROWCOUNT;
  SELECT @deleted AS Deleted,
    CASE WHEN EXISTS (SELECT 1 FROM dbo.FeedbackVote WHERE CreatedAt < DATEADD(day, -90, @now))
      OR EXISTS (SELECT 1 FROM dbo.GuideExperimentTotals WHERE ExperimentStart < DATEADD(day, -90, @now))
      OR EXISTS (SELECT 1 FROM dbo.ExperimentAssignment WHERE AssignedAt < DATEADD(day, -90, @now))
      OR EXISTS (SELECT 1 FROM dbo.DailyAggregate WHERE AggregateDate < DATEADD(month, -12, CONVERT(date, @now)))
      OR EXISTS (SELECT 1 FROM dbo.BehaviorChange WHERE ChangedAt < DATEADD(month, -12, @now))
      OR EXISTS (SELECT 1 FROM dbo.OwnerSecurityEvent WHERE CreatedAt < DATEADD(day, -30, @now))
      OR EXISTS (SELECT 1 FROM dbo.OwnerMfaChallenge WHERE ExpiresAt <= @now OR CreatedAt < DATEADD(day, -1, @now))
      OR EXISTS (SELECT 1 FROM dbo.OwnerSession WHERE RevokedAt IS NOT NULL
          OR LastSeenAt <= DATEADD(minute, -15, @now) OR AbsoluteExpiresAt <= @now)
      THEN 1 ELSE 0 END AS Backlog;
END;
');
COMMIT TRANSACTION;
