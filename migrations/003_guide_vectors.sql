/*
  Prepared migration only. Azure SQL VECTOR(1536), VECTOR_DISTANCE, network
  access and permissions must be verified before applying. No vector index:
  the current real corpus contains only 85 embeddings.
  The earlier staged GuideContent JSON table is not used for retrieval.
*/
SET XACT_ABORT ON;
BEGIN TRANSACTION;
DECLARE @MigrationLockResult int;
EXEC @MigrationLockResult = sys.sp_getapplock @Resource = N'portfolio-reviewed-migrations',
  @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 8000;
IF @MigrationLockResult < 0 THROW 51003, 'Migration lock unavailable.', 1;
IF OBJECT_ID(N'dbo.GuideVectorContent', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.GuideVectorContent (
    ContentId nvarchar(160) NOT NULL PRIMARY KEY,
    Title nvarchar(300) NOT NULL,
    SourceUri nvarchar(500) NOT NULL,
    ChunkText nvarchar(max) NOT NULL,
    ContentSha256 char(64) NOT NULL,
    SourceRevision char(64) NOT NULL,
    EmbeddingModel nvarchar(100) NOT NULL,
    EmbeddingDimension int NOT NULL,
    Embedding VECTOR(1536) NOT NULL,
    CONSTRAINT CK_GuideVectorContent_Dimension CHECK (EmbeddingDimension = 1536)
  );
END;
COMMIT TRANSACTION;
