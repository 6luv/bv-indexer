-- 공개 서버에서 작업을 시작한 방문자를 구분한다. 내 컴퓨터에서 켠 서버는 비워 둔다.
ALTER TABLE "sync_jobs" ADD COLUMN "owner_hash" CHAR(64);
CREATE INDEX "sync_jobs_owner_hash_idx" ON "sync_jobs"("owner_hash");

-- 같은 사람이 같은 지갑의 같은 작업을 두 번 실행하지 못하게 한다.
DROP INDEX "sync_jobs_one_active_key";
CREATE UNIQUE INDEX "sync_jobs_one_active_key" ON "sync_jobs"("wallet_address", "type", COALESCE("owner_hash", '')) WHERE "status" IN ('RUNNING', 'RETRYING');
