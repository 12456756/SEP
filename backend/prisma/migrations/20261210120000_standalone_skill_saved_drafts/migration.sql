-- Independent Skill saves. This table is intentionally separate from employee-bound Capability/SkillVersion.
CREATE TYPE "StandaloneSkillStatus" AS ENUM ('SAVED_NOT_SUBMITTED');

CREATE TABLE "standalone_skills" (
    "id" TEXT NOT NULL,
    "enterpriseId" TEXT,
    "enterpriseName" TEXT NOT NULL,
    "ownerId" TEXT,
    "ownerName" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "StandaloneSkillStatus" NOT NULL DEFAULT 'SAVED_NOT_SUBMITTED',
    "currentRevision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "standalone_skills_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "standalone_skill_revisions" (
    "id" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "packageKey" TEXT NOT NULL,
    "packageSha256" CHAR(64) NOT NULL,
    "packageFilename" TEXT NOT NULL,
    "packageBytes" INTEGER NOT NULL,
    "packageFileCount" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "standalone_skill_revisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "standalone_skills_enterpriseId_updatedAt_id_idx" ON "standalone_skills"("enterpriseId", "updatedAt", "id");
CREATE INDEX "standalone_skills_ownerId_updatedAt_id_idx" ON "standalone_skills"("ownerId", "updatedAt", "id");
CREATE UNIQUE INDEX "standalone_skill_revisions_idempotencyKey_key" ON "standalone_skill_revisions"("idempotencyKey");
CREATE INDEX "standalone_skill_revisions_skillId_createdAt_id_idx" ON "standalone_skill_revisions"("skillId", "createdAt", "id");
CREATE UNIQUE INDEX "standalone_skill_revisions_skillId_revision_key" ON "standalone_skill_revisions"("skillId", "revision");

ALTER TABLE "standalone_skills" ADD CONSTRAINT "standalone_skills_enterpriseId_fkey" FOREIGN KEY ("enterpriseId") REFERENCES "enterprises"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "standalone_skills" ADD CONSTRAINT "standalone_skills_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "standalone_skill_revisions" ADD CONSTRAINT "standalone_skill_revisions_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "standalone_skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;
