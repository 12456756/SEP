-- AlterTable
ALTER TABLE "standalone_skills" ADD COLUMN     "adoptedAt" TIMESTAMP(3),
ADD COLUMN     "adoptedById" TEXT,
ADD COLUMN     "adoptedByName" TEXT,
ADD COLUMN     "adoptedRevision" INTEGER;

-- CreateIndex
CREATE INDEX "standalone_skills_enterpriseId_adoptedRevision_idx" ON "standalone_skills"("enterpriseId", "adoptedRevision");

-- AddForeignKey
ALTER TABLE "standalone_skills" ADD CONSTRAINT "standalone_skills_id_adoptedRevision_fkey" FOREIGN KEY ("id", "adoptedRevision") REFERENCES "standalone_skill_revisions"("skillId", "revision") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "standalone_skills" ADD CONSTRAINT "standalone_skills_adoptedById_fkey" FOREIGN KEY ("adoptedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
