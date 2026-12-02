/*
  Prepared migration only. Do not execute until Azure SQL compatibility,
  permissions, configuration, backups, and the migration plan are verified.
  Contains no database/server names, credentials, visitor identifiers, or
  submitted question/job-description/answer fields.
*/
SET XACT_ABORT ON;

DECLARE @ExpectedColumns TABLE (
  TableName sysname NOT NULL,
  ColumnName sysname NOT NULL,
  TypeName sysname NOT NULL,
  MaxLength smallint NOT NULL,
  IsNullable bit NOT NULL,
  IsIdentity bit NOT NULL,
  PRIMARY KEY (TableName, ColumnName)
);

INSERT INTO @ExpectedColumns
  (TableName, ColumnName, TypeName, MaxLength, IsNullable, IsIdentity)
VALUES
  ('GuideContent', 'ContentId', 'nvarchar', 320, 0, 0),
  ('GuideContent', 'Title', 'nvarchar', 600, 0, 0),
  ('GuideContent', 'SourceUri', 'nvarchar', 1000, 0, 0),
  ('GuideContent', 'ChunkText', 'nvarchar', -1, 0, 0),
  ('GuideContent', 'ContentSha256', 'char', 64, 0, 0),
  ('GuideContent', 'SourceRevision', 'nvarchar', 200, 0, 0),
  ('GuideContent', 'EmbeddingModel', 'nvarchar', 200, 0, 0),
  ('GuideContent', 'EmbeddingDimension', 'int', 4, 0, 0),
  ('GuideContent', 'EmbeddingJson', 'nvarchar', -1, 0, 0),
  ('GuideContent', 'IndexedAt', 'datetime2', 6, 0, 0),
  ('DailyAggregate', 'AggregateDate', 'date', 3, 0, 0),
  ('DailyAggregate', 'Metric', 'varchar', 40, 0, 0),
  ('DailyAggregate', 'Module', 'varchar', 12, 0, 0),
  ('DailyAggregate', 'PageKey', 'varchar', 64, 0, 0),
  ('DailyAggregate', 'Total', 'bigint', 8, 0, 0),
  ('DailyAggregate', 'UpdatedAt', 'datetime2', 6, 0, 0),
  ('FeedbackVote', 'VoteId', 'bigint', 8, 0, 1),
  ('FeedbackVote', 'Module', 'varchar', 8, 0, 0),
  ('FeedbackVote', 'ResponseId', 'uniqueidentifier', 16, 0, 0),
  ('FeedbackVote', 'Vote', 'varchar', 4, 0, 0),
  ('FeedbackVote', 'CreatedAt', 'datetime2', 6, 0, 0),
  ('ExperimentAssignment', 'AssignmentId', 'bigint', 8, 0, 1),
  ('ExperimentAssignment', 'Module', 'varchar', 8, 0, 0),
  ('ExperimentAssignment', 'ExperimentKey', 'varchar', 40, 0, 0),
  ('ExperimentAssignment', 'ResponseId', 'uniqueidentifier', 16, 0, 0),
  ('ExperimentAssignment', 'Arm', 'char', 1, 0, 0),
  ('ExperimentAssignment', 'AssignedAt', 'datetime2', 6, 0, 0),
  ('BehaviorChange', 'ChangeId', 'bigint', 8, 0, 1),
  ('BehaviorChange', 'Module', 'varchar', 8, 0, 0),
  ('BehaviorChange', 'ChangeKind', 'varchar', 12, 0, 0),
  ('BehaviorChange', 'SettingKey', 'varchar', 48, 0, 0),
  ('BehaviorChange', 'PreviousValue', 'varchar', 48, 0, 0),
  ('BehaviorChange', 'NewValue', 'varchar', 48, 0, 0),
  ('BehaviorChange', 'ChangedAt', 'datetime2', 6, 0, 0),
  ('OwnerMfaChallenge', 'ChallengeId', 'uniqueidentifier', 16, 0, 0),
  ('OwnerMfaChallenge', 'ChallengeHash', 'binary', 32, 0, 0),
  ('OwnerMfaChallenge', 'CreatedAt', 'datetime2', 6, 0, 0),
  ('OwnerMfaChallenge', 'ExpiresAt', 'datetime2', 6, 0, 0),
  ('OwnerMfaChallenge', 'LastSentAt', 'datetime2', 6, 0, 0),
  ('OwnerMfaChallenge', 'FailedAttempts', 'tinyint', 1, 0, 0),
  ('OwnerMfaChallenge', 'ConsumedAt', 'datetime2', 6, 1, 0),
  ('OwnerSession', 'SessionId', 'bigint', 8, 0, 1),
  ('OwnerSession', 'TokenHash', 'binary', 32, 0, 0),
  ('OwnerSession', 'CreatedAt', 'datetime2', 6, 0, 0),
  ('OwnerSession', 'LastSeenAt', 'datetime2', 6, 0, 0),
  ('OwnerSession', 'AbsoluteExpiresAt', 'datetime2', 6, 0, 0),
  ('OwnerSession', 'RevokedAt', 'datetime2', 6, 1, 0),
  ('OwnerSecurityEvent', 'SecurityEventId', 'bigint', 8, 0, 1),
  ('OwnerSecurityEvent', 'EventCode', 'varchar', 32, 0, 0),
  ('OwnerSecurityEvent', 'CreatedAt', 'datetime2', 6, 0, 0);

IF EXISTS (
  SELECT 1
  FROM @ExpectedColumns AS expected
  INNER JOIN sys.schemas AS schemaInfo ON schemaInfo.name = N'dbo'
  INNER JOIN sys.tables AS existingTable
    ON existingTable.schema_id = schemaInfo.schema_id
    AND existingTable.name COLLATE DATABASE_DEFAULT = expected.TableName
  LEFT JOIN sys.columns AS existingColumn
    ON existingColumn.object_id = existingTable.object_id
    AND existingColumn.name COLLATE DATABASE_DEFAULT = expected.ColumnName
  LEFT JOIN sys.types AS existingType
    ON existingType.user_type_id = existingColumn.user_type_id
  WHERE existingColumn.column_id IS NULL
     OR existingType.name COLLATE DATABASE_DEFAULT <> expected.TypeName
     OR existingColumn.max_length <> expected.MaxLength
     OR existingColumn.is_nullable <> expected.IsNullable
     OR existingColumn.is_identity <> expected.IsIdentity
)
BEGIN
  ;THROW 51000, 'Existing interaction table columns do not match the migration shape; no DDL was applied.', 1;
END;

IF EXISTS (
  SELECT 1
  FROM sys.schemas AS schemaInfo
  INNER JOIN sys.tables AS existingTable ON existingTable.schema_id = schemaInfo.schema_id
  INNER JOIN sys.columns AS existingColumn ON existingColumn.object_id = existingTable.object_id
  WHERE schemaInfo.name = N'dbo'
    AND existingTable.name IN (
      N'GuideContent', N'DailyAggregate', N'FeedbackVote', N'ExperimentAssignment',
      N'BehaviorChange', N'OwnerMfaChallenge', N'OwnerSession', N'OwnerSecurityEvent'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM @ExpectedColumns AS expected
      WHERE expected.TableName = existingTable.name COLLATE DATABASE_DEFAULT
        AND expected.ColumnName = existingColumn.name COLLATE DATABASE_DEFAULT
    )
)
BEGIN
  ;THROW 51001, 'Existing interaction table has unexpected columns; no DDL was applied.', 1;
END;

DECLARE @ExpectedKeys TABLE (
  TableName sysname NOT NULL,
  KeyName sysname NOT NULL,
  KeyType char(2) NOT NULL,
  FirstColumn sysname NOT NULL,
  SecondColumn sysname NULL,
  ThirdColumn sysname NULL,
  FourthColumn sysname NULL,
  PRIMARY KEY (TableName, KeyName)
);

INSERT INTO @ExpectedKeys
  (TableName, KeyName, KeyType, FirstColumn, SecondColumn, ThirdColumn, FourthColumn)
VALUES
  ('GuideContent', 'PK_GuideContent', 'PK', 'ContentId', NULL, NULL, NULL),
  ('DailyAggregate', 'PK_DailyAggregate', 'PK', 'AggregateDate', 'Metric', 'Module', 'PageKey'),
  ('FeedbackVote', 'PK_FeedbackVote', 'PK', 'VoteId', NULL, NULL, NULL),
  ('FeedbackVote', 'UQ_FeedbackVote_Response', 'UQ', 'Module', 'ResponseId', NULL, NULL),
  ('ExperimentAssignment', 'PK_ExperimentAssignment', 'PK', 'AssignmentId', NULL, NULL, NULL),
  ('ExperimentAssignment', 'UQ_ExperimentAssignment_Response', 'UQ', 'ExperimentKey', 'ResponseId', NULL, NULL),
  ('BehaviorChange', 'PK_BehaviorChange', 'PK', 'ChangeId', NULL, NULL, NULL),
  ('OwnerMfaChallenge', 'PK_OwnerMfaChallenge', 'PK', 'ChallengeId', NULL, NULL, NULL),
  ('OwnerSession', 'PK_OwnerSession', 'PK', 'SessionId', NULL, NULL, NULL),
  ('OwnerSession', 'UQ_OwnerSession_TokenHash', 'UQ', 'TokenHash', NULL, NULL, NULL),
  ('OwnerSecurityEvent', 'PK_OwnerSecurityEvent', 'PK', 'SecurityEventId', NULL, NULL, NULL);

IF EXISTS (
  SELECT 1
  FROM @ExpectedKeys AS expected
  INNER JOIN sys.schemas AS schemaInfo ON schemaInfo.name = N'dbo'
  INNER JOIN sys.tables AS existingTable
    ON existingTable.schema_id = schemaInfo.schema_id
    AND existingTable.name COLLATE DATABASE_DEFAULT = expected.TableName
  WHERE NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints AS keyConstraint
    INNER JOIN sys.index_columns AS indexColumn
      ON indexColumn.object_id = keyConstraint.parent_object_id
      AND indexColumn.index_id = keyConstraint.unique_index_id
      AND indexColumn.key_ordinal > 0
    INNER JOIN sys.columns AS keyColumn
      ON keyColumn.object_id = indexColumn.object_id
      AND keyColumn.column_id = indexColumn.column_id
    WHERE keyConstraint.parent_object_id = existingTable.object_id
      AND keyConstraint.name COLLATE DATABASE_DEFAULT = expected.KeyName
      AND keyConstraint.type COLLATE DATABASE_DEFAULT = expected.KeyType
    GROUP BY keyConstraint.object_id
    HAVING COUNT(*) = CASE
        WHEN expected.FourthColumn IS NOT NULL THEN 4
        WHEN expected.ThirdColumn IS NOT NULL THEN 3
        WHEN expected.SecondColumn IS NOT NULL THEN 2
        ELSE 1
      END
      AND MAX(CASE WHEN indexColumn.key_ordinal = 1 THEN keyColumn.name COLLATE DATABASE_DEFAULT END) = expected.FirstColumn
      AND ISNULL(MAX(CASE WHEN indexColumn.key_ordinal = 2 THEN keyColumn.name COLLATE DATABASE_DEFAULT END), N'') = ISNULL(expected.SecondColumn, N'')
      AND ISNULL(MAX(CASE WHEN indexColumn.key_ordinal = 3 THEN keyColumn.name COLLATE DATABASE_DEFAULT END), N'') = ISNULL(expected.ThirdColumn, N'')
      AND ISNULL(MAX(CASE WHEN indexColumn.key_ordinal = 4 THEN keyColumn.name COLLATE DATABASE_DEFAULT END), N'') = ISNULL(expected.FourthColumn, N'')
  )
)
BEGIN
  ;THROW 51002, 'Existing interaction table keys do not match the migration shape; no DDL was applied.', 1;
END;

IF EXISTS (
  SELECT 1
  FROM sys.schemas AS schemaInfo
  INNER JOIN sys.tables AS existingTable ON existingTable.schema_id = schemaInfo.schema_id
  INNER JOIN sys.key_constraints AS existingKey
    ON existingKey.parent_object_id = existingTable.object_id
  WHERE schemaInfo.name = N'dbo'
    AND existingTable.name IN (
      N'GuideContent', N'DailyAggregate', N'FeedbackVote', N'ExperimentAssignment',
      N'BehaviorChange', N'OwnerMfaChallenge', N'OwnerSession', N'OwnerSecurityEvent'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM @ExpectedKeys AS expected
      WHERE expected.TableName = existingTable.name COLLATE DATABASE_DEFAULT
        AND expected.KeyName = existingKey.name COLLATE DATABASE_DEFAULT
        AND expected.KeyType = existingKey.type COLLATE DATABASE_DEFAULT
    )
)
BEGIN
  ;THROW 51005, 'Existing interaction table has unexpected primary or unique keys; no DDL was applied.', 1;
END;

DECLARE @ExpectedChecks TABLE (
  TableName sysname NOT NULL,
  ConstraintName sysname NOT NULL,
  Definition nvarchar(2000) NOT NULL,
  PRIMARY KEY (TableName, ConstraintName)
);

INSERT INTO @ExpectedChecks (TableName, ConstraintName, Definition)
VALUES
  ('GuideContent', 'CK_GuideContent_Dimension', N'EmbeddingDimension>0'),
  ('GuideContent', 'CK_GuideContent_EmbeddingJson', N'ISJSON(EmbeddingJson)=1'),
  ('DailyAggregate', 'CK_DailyAggregate_Metric',
    N'MetricIN(''page_view'',''ai_request'',''resume_download_link_click'',''feedback_up'',''feedback_down'')'),
  ('DailyAggregate', 'CK_DailyAggregate_Module', N'ModuleIN(''site'',''guide'',''fit'',''resume'')'),
  ('DailyAggregate', 'CK_DailyAggregate_Total', N'Total>=0'),
  ('FeedbackVote', 'CK_FeedbackVote_Module', N'ModuleIN(''guide'',''fit'')'),
  ('FeedbackVote', 'CK_FeedbackVote_Vote', N'VoteIN(''up'',''down'')'),
  ('ExperimentAssignment', 'CK_ExperimentAssignment_Module', N'ModuleIN(''guide'',''fit'')'),
  ('ExperimentAssignment', 'CK_ExperimentAssignment_Arm', N'ArmIN(''B'',''C'')'),
  ('BehaviorChange', 'CK_BehaviorChange_Module', N'ModuleIN(''guide'',''fit'')'),
  ('BehaviorChange', 'CK_BehaviorChange_Kind', N'ChangeKindIN(''promote'',''revert'',''disable'',''enable'')'),
  ('OwnerMfaChallenge', 'CK_OwnerMfaChallenge_Attempts', N'FailedAttempts<=5'),
  ('OwnerMfaChallenge', 'CK_OwnerMfaChallenge_Expiry', N'ExpiresAt>CreatedAt'),
  ('OwnerMfaChallenge', 'CK_OwnerMfaChallenge_Ttl', N'ExpiresAt<=DATEADD(minute,5,CreatedAt)'),
  ('OwnerSession', 'CK_OwnerSession_Expiry',
    N'AbsoluteExpiresAt>CreatedAtANDAbsoluteExpiresAt<=DATEADD(hour,8,CreatedAt)');

IF EXISTS (
  SELECT 1
  FROM @ExpectedChecks AS expected
  INNER JOIN sys.schemas AS schemaInfo ON schemaInfo.name = N'dbo'
  INNER JOIN sys.tables AS existingTable
    ON existingTable.schema_id = schemaInfo.schema_id
    AND existingTable.name COLLATE DATABASE_DEFAULT = expected.TableName
  WHERE NOT EXISTS (
    SELECT 1
    FROM sys.check_constraints AS existingCheck
    WHERE existingCheck.parent_object_id = existingTable.object_id
      AND existingCheck.name COLLATE DATABASE_DEFAULT = expected.ConstraintName
      AND existingCheck.is_disabled = 0
      AND existingCheck.is_not_trusted = 0
      AND REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
        LOWER(existingCheck.definition), N'[', N''), N']', N''), N' ', N''), N'(', N''), N')', N''),
        CHAR(9), N''), CHAR(10), N''), CHAR(13), N'')
        COLLATE DATABASE_DEFAULT = LOWER(expected.Definition)
  )
)
BEGIN
  ;THROW 51003, 'Existing interaction table checks are missing, disabled, or untrusted; no DDL was applied.', 1;
END;

IF EXISTS (
  SELECT 1
  FROM sys.schemas AS schemaInfo
  INNER JOIN sys.tables AS existingTable ON existingTable.schema_id = schemaInfo.schema_id
  INNER JOIN sys.check_constraints AS existingCheck
    ON existingCheck.parent_object_id = existingTable.object_id
  WHERE schemaInfo.name = N'dbo'
    AND existingTable.name IN (
      N'GuideContent', N'DailyAggregate', N'FeedbackVote', N'ExperimentAssignment',
      N'BehaviorChange', N'OwnerMfaChallenge', N'OwnerSession', N'OwnerSecurityEvent'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM @ExpectedChecks AS expected
      WHERE expected.TableName = existingTable.name COLLATE DATABASE_DEFAULT
        AND expected.ConstraintName = existingCheck.name COLLATE DATABASE_DEFAULT
    )
)
BEGIN
  ;THROW 51004, 'Existing interaction table has unexpected check constraints; no DDL was applied.', 1;
END;

BEGIN TRANSACTION;
DECLARE @MigrationLockResult int;
EXEC @MigrationLockResult = sys.sp_getapplock @Resource = N'portfolio-reviewed-migrations',
  @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 8000;
IF @MigrationLockResult < 0 THROW 51003, 'Migration lock unavailable.', 1;

IF OBJECT_ID(N'dbo.GuideContent', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.GuideContent (
    ContentId nvarchar(160) NOT NULL,
    Title nvarchar(300) NOT NULL,
    SourceUri nvarchar(500) NOT NULL,
    ChunkText nvarchar(max) NOT NULL,
    ContentSha256 char(64) NOT NULL,
    SourceRevision nvarchar(100) NOT NULL,
    EmbeddingModel nvarchar(100) NOT NULL,
    EmbeddingDimension int NOT NULL,
    EmbeddingJson nvarchar(max) NOT NULL,
    IndexedAt datetime2(0) NOT NULL,
    CONSTRAINT PK_GuideContent PRIMARY KEY (ContentId),
    CONSTRAINT CK_GuideContent_Dimension CHECK (EmbeddingDimension > 0),
    CONSTRAINT CK_GuideContent_EmbeddingJson CHECK (ISJSON(EmbeddingJson) = 1)
  );
END;

IF OBJECT_ID(N'dbo.DailyAggregate', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.DailyAggregate (
    AggregateDate date NOT NULL,
    Metric varchar(40) NOT NULL,
    Module varchar(12) NOT NULL,
    PageKey varchar(64) NOT NULL CONSTRAINT DF_DailyAggregate_PageKey DEFAULT (''),
    Total bigint NOT NULL,
    UpdatedAt datetime2(0) NOT NULL CONSTRAINT DF_DailyAggregate_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_DailyAggregate PRIMARY KEY (AggregateDate, Metric, Module, PageKey),
    CONSTRAINT CK_DailyAggregate_Metric CHECK (Metric IN (
      'page_view', 'ai_request', 'resume_download_link_click',
      'feedback_up', 'feedback_down'
    )),
    CONSTRAINT CK_DailyAggregate_Module CHECK (Module IN ('site', 'guide', 'fit', 'resume')),
    CONSTRAINT CK_DailyAggregate_Total CHECK (Total >= 0)
  );
END;

IF OBJECT_ID(N'dbo.FeedbackVote', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.FeedbackVote (
    VoteId bigint IDENTITY(1,1) NOT NULL,
    Module varchar(8) NOT NULL,
    ResponseId uniqueidentifier NOT NULL,
    Vote varchar(4) NOT NULL,
    CreatedAt datetime2(0) NOT NULL CONSTRAINT DF_FeedbackVote_CreatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_FeedbackVote PRIMARY KEY (VoteId),
    CONSTRAINT CK_FeedbackVote_Module CHECK (Module IN ('guide', 'fit')),
    CONSTRAINT CK_FeedbackVote_Vote CHECK (Vote IN ('up', 'down')),
    CONSTRAINT UQ_FeedbackVote_Response UNIQUE (Module, ResponseId)
  );
END;

IF OBJECT_ID(N'dbo.ExperimentAssignment', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ExperimentAssignment (
    AssignmentId bigint IDENTITY(1,1) NOT NULL,
    Module varchar(8) NOT NULL,
    ExperimentKey varchar(40) NOT NULL,
    ResponseId uniqueidentifier NOT NULL,
    Arm char(1) NOT NULL,
    AssignedAt datetime2(0) NOT NULL CONSTRAINT DF_ExperimentAssignment_AssignedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_ExperimentAssignment PRIMARY KEY (AssignmentId),
    CONSTRAINT CK_ExperimentAssignment_Module CHECK (Module IN ('guide', 'fit')),
    CONSTRAINT CK_ExperimentAssignment_Arm CHECK (Arm IN ('B', 'C')),
    CONSTRAINT UQ_ExperimentAssignment_Response UNIQUE (ExperimentKey, ResponseId)
  );
END;

IF OBJECT_ID(N'dbo.BehaviorChange', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.BehaviorChange (
    ChangeId bigint IDENTITY(1,1) NOT NULL,
    Module varchar(8) NOT NULL,
    ChangeKind varchar(12) NOT NULL,
    SettingKey varchar(48) NOT NULL,
    PreviousValue varchar(48) NOT NULL,
    NewValue varchar(48) NOT NULL,
    ChangedAt datetime2(0) NOT NULL CONSTRAINT DF_BehaviorChange_ChangedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_BehaviorChange PRIMARY KEY (ChangeId),
    CONSTRAINT CK_BehaviorChange_Module CHECK (Module IN ('guide', 'fit')),
    CONSTRAINT CK_BehaviorChange_Kind CHECK (ChangeKind IN ('promote', 'revert', 'disable', 'enable'))
  );
END;

IF OBJECT_ID(N'dbo.OwnerMfaChallenge', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.OwnerMfaChallenge (
    ChallengeId uniqueidentifier NOT NULL,
    ChallengeHash binary(32) NOT NULL,
    CreatedAt datetime2(0) NOT NULL CONSTRAINT DF_OwnerMfaChallenge_CreatedAt DEFAULT (SYSUTCDATETIME()),
    ExpiresAt datetime2(0) NOT NULL,
    LastSentAt datetime2(0) NOT NULL,
    FailedAttempts tinyint NOT NULL CONSTRAINT DF_OwnerMfaChallenge_FailedAttempts DEFAULT (0),
    ConsumedAt datetime2(0) NULL,
    CONSTRAINT PK_OwnerMfaChallenge PRIMARY KEY (ChallengeId),
    CONSTRAINT CK_OwnerMfaChallenge_Attempts CHECK (FailedAttempts <= 5),
    CONSTRAINT CK_OwnerMfaChallenge_Expiry CHECK (ExpiresAt > CreatedAt),
    CONSTRAINT CK_OwnerMfaChallenge_Ttl CHECK (ExpiresAt <= DATEADD(minute, 5, CreatedAt))
  );
END;

IF OBJECT_ID(N'dbo.OwnerSession', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.OwnerSession (
    SessionId bigint IDENTITY(1,1) NOT NULL,
    TokenHash binary(32) NOT NULL,
    CreatedAt datetime2(0) NOT NULL CONSTRAINT DF_OwnerSession_CreatedAt DEFAULT (SYSUTCDATETIME()),
    LastSeenAt datetime2(0) NOT NULL,
    AbsoluteExpiresAt datetime2(0) NOT NULL,
    RevokedAt datetime2(0) NULL,
    CONSTRAINT PK_OwnerSession PRIMARY KEY (SessionId),
    CONSTRAINT UQ_OwnerSession_TokenHash UNIQUE (TokenHash),
    CONSTRAINT CK_OwnerSession_Expiry CHECK (
      AbsoluteExpiresAt > CreatedAt
      AND AbsoluteExpiresAt <= DATEADD(hour, 8, CreatedAt)
    )
  );
END;

IF OBJECT_ID(N'dbo.OwnerSecurityEvent', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.OwnerSecurityEvent (
    SecurityEventId bigint IDENTITY(1,1) NOT NULL,
    EventCode varchar(32) NOT NULL,
    CreatedAt datetime2(0) NOT NULL CONSTRAINT DF_OwnerSecurityEvent_CreatedAt DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_OwnerSecurityEvent PRIMARY KEY (SecurityEventId)
  );
END;

-- Never replace an existing retention procedure, even outside the runner.
IF OBJECT_ID(N'dbo.PrunePortfolioRecords') IS NOT NULL
  THROW 51002, 'Existing retention procedure requires manual preflight.', 1;
EXEC(N'
CREATE OR ALTER PROCEDURE dbo.PrunePortfolioRecords @BatchSize int = 100
AS
BEGIN
  SET NOCOUNT ON;
  THROW 51006, ''Retention cleanup requires migration 004.'', 1;
END;
');

COMMIT TRANSACTION;
