import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { archiveItem } from "../lib/archive.js";
import { requireAuth } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { canPerform } from "../lib/permissions.js";
import { prisma } from "../lib/prisma.js";
import { markSearchIndexDeleted, upsertSearchIndex } from "../lib/search.js";
import { readStoredFile, saveUpload } from "../lib/storage.js";

const targetIdSchema = z.object({
  id: z.string().min(1),
});

export async function attachmentRoutes(app: FastifyInstance) {
  app.get("/documents/:id/attachments", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const attachments = await prisma.attachment.findMany({
      where: {
        documentId: params.id,
        deletedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });

    return { attachments };
  });

  app.post("/documents/:id/attachments", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const document = await prisma.document.findFirst({
      where: { id: params.id, deletedAt: null },
      select: { id: true, spaceId: true },
    });

    if (!document) {
      return reply.code(404).send({ error: "Document not found" });
    }

    const file = await request.file();

    if (!file) {
      return reply.code(400).send({ error: "File is required" });
    }

    const saved = await saveUpload({
      file,
      spaceId: document.spaceId,
      documentId: document.id,
    });

    if (file.file.truncated) {
      return reply.code(413).send({ error: "File is too large" });
    }

    const attachment = await prisma.attachment.create({
      data: {
        filename: saved.filename,
        extension: saved.extension,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        storageKey: saved.storageKey,
        kind: saved.kind,
        spaceId: document.spaceId,
        documentId: document.id,
        uploadedById: request.user!.id,
      },
    });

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

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "attachment.uploaded",
      targetType: "ATTACHMENT",
      targetId: attachment.id,
      metadata: {
        documentId: document.id,
        spaceId: document.spaceId,
        filename: attachment.filename,
        sizeBytes: attachment.sizeBytes,
      },
    });

    return reply.code(201).send({ attachment });
  });

  app.get("/attachments/:id/download", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "ATTACHMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const attachment = await prisma.attachment.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!attachment) {
      return reply.code(404).send({ error: "Attachment not found" });
    }

    const stream = readStoredFile(attachment.storageKey);

    if (!stream) {
      return reply.code(404).send({ error: "Stored file not found" });
    }

    return reply
      .header("content-type", attachment.mimeType)
      .header("content-disposition", `attachment; filename="${attachment.filename.replace(/"/g, "")}"`)
      .send(stream);
  });

  app.delete("/attachments/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "DELETE", { type: "ATTACHMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const attachment = await prisma.attachment.update({
      where: { id: params.id },
      data: { deletedAt: new Date() },
    });

    const trashItem = await archiveItem({
      itemType: "ATTACHMENT",
      itemId: attachment.id,
      deletedByUserId: request.user!.id,
      metadata: {
        filename: attachment.filename,
        documentId: attachment.documentId,
        spaceId: attachment.spaceId,
      },
    });

    await markSearchIndexDeleted({
      targetType: "ATTACHMENT",
      targetId: attachment.id,
      deletedAt: attachment.deletedAt ?? new Date(),
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "attachment.deleted",
      targetType: "ATTACHMENT",
      targetId: attachment.id,
      metadata: { trashItemId: trashItem.id },
    });

    return { ok: true, trashItem };
  });
}
