import type { SearchTargetType } from "@winki/db";
import { prisma } from "./prisma.js";

type SearchIndexInput = {
  targetType: SearchTargetType;
  targetId: string;
  title: string;
  body?: string;
  tags?: string[];
  spaceId?: string | null;
  folderId?: string | null;
  documentId?: string | null;
  ownerUserId?: string | null;
  targetCreatedAt?: Date | null;
  targetUpdatedAt?: Date | null;
  deletedAt?: Date | null;
};

export async function upsertSearchIndex(input: SearchIndexInput) {
  return prisma.searchIndex.upsert({
    where: {
      targetType_targetId: {
        targetType: input.targetType,
        targetId: input.targetId,
      },
    },
    update: {
      title: input.title,
      body: input.body ?? "",
      tags: input.tags ?? [],
      spaceId: input.spaceId,
      folderId: input.folderId,
      documentId: input.documentId,
      ownerUserId: input.ownerUserId,
      targetCreatedAt: input.targetCreatedAt,
      targetUpdatedAt: input.targetUpdatedAt,
      deletedAt: input.deletedAt,
    },
    create: {
      targetType: input.targetType,
      targetId: input.targetId,
      title: input.title,
      body: input.body ?? "",
      tags: input.tags ?? [],
      spaceId: input.spaceId,
      folderId: input.folderId,
      documentId: input.documentId,
      ownerUserId: input.ownerUserId,
      targetCreatedAt: input.targetCreatedAt,
      targetUpdatedAt: input.targetUpdatedAt,
      deletedAt: input.deletedAt,
    },
  });
}

export async function markSearchIndexDeleted(input: {
  targetType?: SearchTargetType;
  targetId?: string;
  spaceId?: string;
  folderIds?: string[];
  documentIds?: string[];
  deletedAt?: Date;
}) {
  const deletedAt = input.deletedAt ?? new Date();

  return prisma.searchIndex.updateMany({
    where: {
      OR: [
        ...(input.targetType && input.targetId
          ? [{ targetType: input.targetType, targetId: input.targetId }]
          : []),
        ...(input.spaceId ? [{ spaceId: input.spaceId }] : []),
        ...(input.folderIds?.length ? [{ folderId: { in: input.folderIds } }] : []),
        ...(input.documentIds?.length ? [{ documentId: { in: input.documentIds } }] : []),
      ],
    },
    data: { deletedAt },
  });
}

export async function rebuildSearchIndex() {
  const [spaces, folders, documents, attachments] = await Promise.all([
    prisma.space.findMany(),
    prisma.folder.findMany(),
    prisma.document.findMany(),
    prisma.attachment.findMany(),
  ]);

  for (const space of spaces) {
    await upsertSearchIndex({
      targetType: "SPACE",
      targetId: space.id,
      title: space.name,
      body: space.description ?? "",
      spaceId: space.id,
      ownerUserId: space.ownerId,
      targetCreatedAt: space.createdAt,
      targetUpdatedAt: space.updatedAt,
      deletedAt: space.deletedAt,
    });
  }

  for (const folder of folders) {
    await upsertSearchIndex({
      targetType: "FOLDER",
      targetId: folder.id,
      title: folder.name,
      spaceId: folder.spaceId,
      folderId: folder.id,
      ownerUserId: folder.createdById,
      targetCreatedAt: folder.createdAt,
      targetUpdatedAt: folder.updatedAt,
      deletedAt: folder.deletedAt,
    });
  }

  for (const document of documents) {
    await upsertSearchIndex({
      targetType: "DOCUMENT",
      targetId: document.id,
      title: document.title,
      body: `${document.description ?? ""}\n${document.contentMarkdown}`,
      tags: document.tags,
      spaceId: document.spaceId,
      folderId: document.folderId,
      documentId: document.id,
      ownerUserId: document.createdById,
      targetCreatedAt: document.createdAt,
      targetUpdatedAt: document.updatedAt,
      deletedAt: document.deletedAt,
    });
  }

  for (const attachment of attachments) {
    await upsertSearchIndex({
      targetType: "ATTACHMENT",
      targetId: attachment.id,
      title: attachment.filename,
      body: `${attachment.extension} ${attachment.mimeType}`,
      spaceId: attachment.spaceId,
      documentId: attachment.documentId,
      ownerUserId: attachment.uploadedById,
      targetCreatedAt: attachment.createdAt,
      targetUpdatedAt: attachment.createdAt,
      deletedAt: attachment.deletedAt,
    });
  }

  return {
    spaces: spaces.length,
    folders: folders.length,
    documents: documents.length,
    attachments: attachments.length,
  };
}
