import { prisma } from "../lib/prisma.js";

export async function purgeExpiredTrash(now = new Date()) {
  const expiredItems = await prisma.trashItem.findMany({
    where: {
      purgeAfter: { lte: now },
      restoredAt: null,
      purgedAt: null,
    },
    take: 100,
  });

  for (const item of expiredItems) {
    await prisma.$transaction(async (tx) => {
      if (item.itemType === "ATTACHMENT") {
        await tx.attachment.deleteMany({ where: { id: item.itemId } });
      }

      if (item.itemType === "DOCUMENT") {
        await tx.document.deleteMany({ where: { id: item.itemId } });
      }

      if (item.itemType === "FOLDER") {
        await tx.folder.deleteMany({ where: { id: item.itemId } });
      }

      if (item.itemType === "SPACE") {
        await tx.space.deleteMany({ where: { id: item.itemId } });
      }

      await tx.searchIndex.deleteMany({
        where: {
          targetType: item.itemType,
          targetId: item.itemId,
        },
      });

      await tx.trashItem.update({
        where: { id: item.id },
        data: { purgedAt: now },
      });

      await tx.activityLog.create({
        data: {
          actorType: "SYSTEM",
          action: "archive.purged",
          targetType: item.itemType,
          targetId: item.itemId,
          metadata: { trashItemId: item.id },
        },
      });
    });
  }

  return { purged: expiredItems.length };
}
