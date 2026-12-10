import type { PermissionAction, PermissionTargetType, SystemRole } from "@winki/db";
import { prisma } from "./prisma.js";

type Actor = {
  id: string;
  role: string;
};

type Target = {
  type: PermissionTargetType;
  id: string;
};

export async function canPerform(actor: Actor, action: PermissionAction, target: Target) {
  if (actor.role === "SUPERADMIN") {
    return true;
  }

  if (actor.role === "ADMIN" && action !== "MANAGE_ACCESS") {
    return true;
  }

  const candidates = await permissionCandidates(target);

  for (const candidate of candidates) {
    const permission = await prisma.permission.findFirst({
      where: {
        targetType: candidate.type,
        targetId: candidate.id,
        action,
        OR: [{ userId: actor.id }, { role: actor.role as SystemRole }],
      },
      orderBy: { createdAt: "desc" },
    });

    if (permission) {
      return permission.allow;
    }
  }

  if (target.type === "SPACE") {
    const space = await prisma.space.findUnique({
      where: { id: target.id },
      select: { ownerId: true },
    });

    return space?.ownerId === actor.id;
  }

  const space = await owningSpace(target);
  return space?.ownerId === actor.id;
}

async function permissionCandidates(target: Target): Promise<Target[]> {
  if (target.type === "SPACE") {
    return [target];
  }

  if (target.type === "FOLDER") {
    const folder = await prisma.folder.findUnique({
      where: { id: target.id },
      select: { spaceId: true },
    });

    return folder ? [target, { type: "SPACE", id: folder.spaceId }] : [target];
  }

  if (target.type === "DOCUMENT") {
    const document = await prisma.document.findUnique({
      where: { id: target.id },
      select: { folderId: true, spaceId: true },
    });

    if (!document) {
      return [target];
    }

    return [
      target,
      ...(document.folderId ? [{ type: "FOLDER" as const, id: document.folderId }] : []),
      { type: "SPACE", id: document.spaceId },
    ];
  }

  const attachment = await prisma.attachment.findUnique({
    where: { id: target.id },
    select: { documentId: true, spaceId: true },
  });

  if (!attachment) {
    return [target];
  }

  return [
    target,
    ...(attachment.documentId ? [{ type: "DOCUMENT" as const, id: attachment.documentId }] : []),
    { type: "SPACE", id: attachment.spaceId },
  ];
}

async function owningSpace(target: Target) {
  if (target.type === "FOLDER") {
    const folder = await prisma.folder.findUnique({
      where: { id: target.id },
      include: { space: true },
    });

    return folder?.space;
  }

  if (target.type === "DOCUMENT") {
    const document = await prisma.document.findUnique({
      where: { id: target.id },
      include: { space: true },
    });

    return document?.space;
  }

  if (target.type === "ATTACHMENT") {
    const attachment = await prisma.attachment.findUnique({
      where: { id: target.id },
      include: { space: true },
    });

    return attachment?.space;
  }

  return null;
}
