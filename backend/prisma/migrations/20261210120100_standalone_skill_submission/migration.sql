-- AlterEnum
ALTER TYPE "StandaloneSkillStatus" ADD VALUE 'SUBMITTED';

-- AlterTable
ALTER TABLE "standalone_skills" ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedById" TEXT,
ADD COLUMN     "submittedByName" TEXT,
ADD COLUMN     "submittedRevision" INTEGER;

-- AddForeignKey
ALTER TABLE "standalone_skills" ADD CONSTRAINT "standalone_skills_id_submittedRevision_fkey" FOREIGN KEY ("id", "submittedRevision") REFERENCES "standalone_skill_revisions"("skillId", "revision") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "standalone_skills" ADD CONSTRAINT "standalone_skills_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
