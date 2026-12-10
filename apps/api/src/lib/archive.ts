import type { ArchiveItemType, SearchTargetType } from "@winki/db";
import type { Prisma } from "@winki/db";
import { addDays } from "./tokens.js";
import { prisma } from "./prisma.js";

export async function currentRetentionDays() {
  const setting = await prisma.appSetting.findUnique({
    where: { key: "archive.retention_days" },
  });

  return typeof setting?.value === "number" ? setting.value : 30;
}

export async function archiveItem(input: {
  itemType: ArchiveItemType;
  itemId: string;
  deletedByUserId: string;
  metadata?: Record<string, unknown>;
}) {
  const now = new Date();
  const retentionDays = await currentRetentionDays();

  return prisma.trashItem.upsert({
    where: {
      itemType_itemId: {
        itemType: input.itemType,
        itemId: input.itemId,
      },
    },
    update: {
      deletedByUserId: input.deletedByUserId,
      deletedAt: now,
      purgeAfter: addDays(now, retentionDays),
      restoredAt: null,
      purgedAt: null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
    create: {
      itemType: input.itemType,
      itemId: input.itemId,
      deletedByUserId: input.deletedByUserId,
      deletedAt: now,
      purgeAfter: addDays(now, retentionDays),
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

export async function restoreArchivedItem(trashItemId: string) {
  const trashItem = await prisma.trashItem.findUniqueOrThrow({
    where: { id: trashItemId },
  });

  if (trashItem.purgedAt) {
    throw new Error("Cannot restore purged item");
  }

  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const searchTargetType = trashItem.itemType as SearchTargetType;

    if (trashItem.itemType === "SPACE") {
      await tx.space.update({ where: { id: trashItem.itemId }, data: { deletedAt: null } });
    }

    if (trashItem.itemType === "FOLDER") {
      await tx.folder.update({ where: { id: trashItem.itemId }, data: { deletedAt: null } });
    }

    if (trashItem.itemType === "DOCUMENT") {
      await tx.document.update({ where: { id: trashItem.itemId }, data: { deletedAt: null } });
    }

    if (trashItem.itemType === "ATTACHMENT") {
      await tx.attachment.update({ where: { id: trashItem.itemId }, data: { deletedAt: null } });
    }

    await tx.searchIndex.updateMany({
      where: {
        targetType: searchTargetType,
        targetId: trashItem.itemId,
      },
      data: { deletedAt: null },
    });

    await tx.trashItem.update({
      where: { id: trashItem.id },
      data: { restoredAt: now },
    });
  });

  return prisma.trashItem.findUniqueOrThrow({
    where: { id: trashItem.id },
  });
}
