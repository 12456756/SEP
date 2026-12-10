-- CreateEnum
CREATE TYPE "SceneCaseAssetStatus" AS ENUM ('PROCESSING', 'READY', 'FAILED', 'DELETING');

-- CreateTable
CREATE TABLE "scene_case_categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scene_case_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scene_case_assets" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" "SceneCaseAssetStatus" NOT NULL DEFAULT 'PROCESSING',
    "bytes" INTEGER NOT NULL,
    "duration" DOUBLE PRECISION,
    "error" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scene_case_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scene_cases" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "videoId" TEXT,
    "coverId" TEXT,
    "published" JSONB,
    "publishedVideoId" TEXT,
    "publishedCoverId" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scene_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "scene_case_categories_name_key" ON "scene_case_categories"("name");

-- CreateIndex
CREATE INDEX "scene_case_assets_status_updatedAt_idx" ON "scene_case_assets"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "scene_cases_publishedAt_idx" ON "scene_cases"("publishedAt");

-- AddForeignKey
ALTER TABLE "scene_cases" ADD CONSTRAINT "scene_cases_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "scene_case_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scene_cases" ADD CONSTRAINT "scene_cases_coverId_fkey" FOREIGN KEY ("coverId") REFERENCES "scene_case_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scene_cases" ADD CONSTRAINT "scene_cases_publishedVideoId_fkey" FOREIGN KEY ("publishedVideoId") REFERENCES "scene_case_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scene_cases" ADD CONSTRAINT "scene_cases_publishedCoverId_fkey" FOREIGN KEY ("publishedCoverId") REFERENCES "scene_case_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
