-- CreateTable
CREATE TABLE "document_drafts" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT,
    "content_markdown" TEXT NOT NULL,
    "base_version" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_drafts_document_id_idx" ON "document_drafts"("document_id");

-- CreateIndex
CREATE INDEX "document_drafts_user_id_idx" ON "document_drafts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_drafts_document_id_user_id_key" ON "document_drafts"("document_id", "user_id");

-- AddForeignKey
ALTER TABLE "document_drafts" ADD CONSTRAINT "document_drafts_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_drafts" ADD CONSTRAINT "document_drafts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
