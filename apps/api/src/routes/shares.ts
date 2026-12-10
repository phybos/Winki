import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import { requireAuth } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { canPerform } from "../lib/permissions.js";
import { prisma } from "../lib/prisma.js";
import { createOpaqueToken, hashToken } from "../lib/tokens.js";

const targetTypeSchema = z.enum(["SPACE", "FOLDER", "DOCUMENT", "ATTACHMENT"]);

const createShareSchema = z.object({
  targetType: targetTypeSchema,
  targetId: z.string().min(1),
  fragmentType: z.enum(["line", "paragraph", "heading", "selection"]).optional(),
  fragmentValue: z.string().max(500).optional(),
  expiresAt: z.coerce.date().optional(),
  maxUses: z.number().int().positive().max(1_000_000).optional(),
});

const listSharesSchema = z.object({
  targetType: targetTypeSchema,
  targetId: z.string().min(1),
});

const shareIdSchema = z.object({
  id: z.string().min(1),
});

const shareTokenSchema = z.object({
  token: z.string().min(32),
});

export async function shareRoutes(app: FastifyInstance) {
  app.post("/shares", { preHandler: requireAuth }, async (request, reply) => {
    const body = createShareSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "MANAGE_ACCESS", {
      type: body.targetType,
      id: body.targetId,
    });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const token = createOpaqueToken();
    const share = await prisma.shareLink.create({
      data: {
        tokenHash: hashToken(token),
        targetType: body.targetType,
        targetId: body.targetId,
        fragmentType: body.fragmentType,
        fragmentValue: body.fragmentValue,
        expiresAt: body.expiresAt,
        maxUses: body.maxUses,
        createdById: request.user!.id,
      },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "share.created",
      targetType: body.targetType,
      targetId: body.targetId,
      metadata: { shareId: share.id, fragmentType: body.fragmentType, expiresAt: body.expiresAt },
    });

    return reply.code(201).send({
      share: publicShare(share),
      token,
      url: `${config.APP_URL}/share/${token}`,
    });
  });

  app.get("/shares", { preHandler: requireAuth }, async (request, reply) => {
    const query = listSharesSchema.parse(request.query);
    const allowed = await canPerform(request.user!, "MANAGE_ACCESS", {
      type: query.targetType,
      id: query.targetId,
    });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const shares = await prisma.shareLink.findMany({
      where: {
        targetType: query.targetType,
        targetId: query.targetId,
      },
      orderBy: { createdAt: "desc" },
    });

    return { shares: shares.map(publicShare) };
  });

  app.delete("/shares/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = shareIdSchema.parse(request.params);
    const share = await prisma.shareLink.findUnique({
      where: { id: params.id },
    });

    if (!share) {
      return reply.code(404).send({ error: "Share link not found" });
    }

    const allowed = await canPerform(request.user!, "MANAGE_ACCESS", {
      type: share.targetType,
      id: share.targetId,
    });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const revoked = await prisma.shareLink.update({
      where: { id: share.id },
      data: { revokedAt: new Date() },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "share.revoked",
      targetType: share.targetType,
      targetId: share.targetId,
      metadata: { shareId: share.id },
    });

    return { share: publicShare(revoked) };
  });

  app.get("/share/:token", async (request, reply) => {
    const params = shareTokenSchema.parse(request.params);
    const share = await prisma.shareLink.findUnique({
      where: { tokenHash: hashToken(params.token) },
    });

    if (!share || share.revokedAt || (share.expiresAt && share.expiresAt <= new Date())) {
      return reply.code(404).send({ error: "Share link not found" });
    }

    if (share.maxUses !== null && share.useCount >= share.maxUses) {
      return reply.code(410).send({ error: "Share link usage limit reached" });
    }

    const target = await resolveSharedTarget(share.targetType, share.targetId);

    if (!target) {
      return reply.code(404).send({ error: "Shared target not found" });
    }

    const updatedShare = await prisma.shareLink.update({
      where: { id: share.id },
      data: { useCount: { increment: 1 } },
    });

    await writeAuditLog({
      request,
      action: "share.opened",
      targetType: share.targetType,
      targetId: share.targetId,
      metadata: { shareId: share.id },
    });

    return {
      share: publicShare(updatedShare),
      target,
    };
  });
}

function publicShare(share: {
  id: string;
  targetType: string;
  targetId: string;
  fragmentType: string | null;
  fragmentValue: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  maxUses: number | null;
  useCount: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: share.id,
    targetType: share.targetType,
    targetId: share.targetId,
    fragmentType: share.fragmentType,
    fragmentValue: share.fragmentValue,
    expiresAt: share.expiresAt,
    revokedAt: share.revokedAt,
    maxUses: share.maxUses,
    useCount: share.useCount,
    createdAt: share.createdAt,
    updatedAt: share.updatedAt,
  };
}

async function resolveSharedTarget(targetType: string, targetId: string) {
  if (targetType === "DOCUMENT") {
    const document = await prisma.document.findFirst({
      where: { id: targetId, deletedAt: null },
      include: { attachments: { where: { deletedAt: null } } },
    });

    return document ? { type: targetType, document } : null;
  }

  if (targetType === "FOLDER") {
    const folder = await prisma.folder.findFirst({
      where: { id: targetId, deletedAt: null },
      include: { documents: { where: { deletedAt: null } } },
    });

    return folder ? { type: targetType, folder } : null;
  }

  if (targetType === "SPACE") {
    const space = await prisma.space.findFirst({
      where: { id: targetId, deletedAt: null },
      include: {
        folders: { where: { deletedAt: null } },
        documents: { where: { deletedAt: null } },
      },
    });

    return space ? { type: targetType, space } : null;
  }

  const attachment = await prisma.attachment.findFirst({
    where: { id: targetId, deletedAt: null },
  });

  return attachment ? { type: targetType, attachment } : null;
}
