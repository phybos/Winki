-- CreateEnum
CREATE TYPE "SearchTargetType" AS ENUM ('SPACE', 'FOLDER', 'DOCUMENT', 'ATTACHMENT');

-- CreateTable
CREATE TABLE "search_indexes" (
    "id" TEXT NOT NULL,
    "target_type" "SearchTargetType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "space_id" TEXT,
    "folder_id" TEXT,
    "document_id" TEXT,
    "owner_user_id" TEXT,
    "target_created_at" TIMESTAMP(3),
    "target_updated_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "search_indexes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "search_indexes_target_type_idx" ON "search_indexes"("target_type");

-- CreateIndex
CREATE INDEX "search_indexes_space_id_idx" ON "search_indexes"("space_id");

-- CreateIndex
CREATE INDEX "search_indexes_folder_id_idx" ON "search_indexes"("folder_id");

-- CreateIndex
CREATE INDEX "search_indexes_document_id_idx" ON "search_indexes"("document_id");

-- CreateIndex
CREATE INDEX "search_indexes_owner_user_id_idx" ON "search_indexes"("owner_user_id");

-- CreateIndex
CREATE INDEX "search_indexes_deleted_at_idx" ON "search_indexes"("deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "search_indexes_target_type_target_id_key" ON "search_indexes"("target_type", "target_id");
