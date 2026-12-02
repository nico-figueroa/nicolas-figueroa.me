/*
  Prepared migration only; not executed. One global owner account, no IP,
  username, password, or other visitor data is stored.
*/
SET XACT_ABORT ON;
BEGIN TRANSACTION;
DECLARE @MigrationLockResult int;
EXEC @MigrationLockResult = sys.sp_getapplock @Resource = N'portfolio-reviewed-migrations',
  @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 8000;
IF @MigrationLockResult < 0 THROW 51003, 'Migration lock unavailable.', 1;
IF OBJECT_ID(N'dbo.OwnerPasswordThrottle', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.OwnerPasswordThrottle (
    AccountId tinyint NOT NULL CONSTRAINT PK_OwnerPasswordThrottle PRIMARY KEY,
    FailedAttempts int NOT NULL,
    LockedUntil datetime2(0) NULL,
    CONSTRAINT CK_OwnerPasswordThrottle_Account CHECK (AccountId = 1),
    CONSTRAINT CK_OwnerPasswordThrottle_Attempts CHECK (FailedAttempts BETWEEN 0 AND 5)
  );
  INSERT INTO dbo.OwnerPasswordThrottle (AccountId, FailedAttempts, LockedUntil)
  VALUES (1, 0, NULL);
END;
COMMIT TRANSACTION;
