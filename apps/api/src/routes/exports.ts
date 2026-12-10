import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  appendDocumentToArchive,
  createDocxArchive,
  createZipArchive,
  documentMarkdown,
  documentPdf,
  documentText,
  safeFilename,
} from "../lib/export.js";
import { requireAuth } from "../lib/auth.js";
import { canPerform } from "../lib/permissions.js";
import { prisma } from "../lib/prisma.js";

const idParamsSchema = z.object({
  id: z.string().min(1),
});

const documentExportQuerySchema = z.object({
  format: z.enum(["md", "txt", "pdf", "docx", "zip"]).default("md"),
});

export async function exportRoutes(app: FastifyInstance) {
  app.get("/documents/:id/export", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParamsSchema.parse(request.params);
    const query = documentExportQuerySchema.parse(request.query);
    const allowed = await canPerform(request.user!, "VIEW", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const document = await prisma.document.findFirst({
      where: { id: params.id, deletedAt: null },
      include: { attachments: { where: { deletedAt: null } } },
    });

    if (!document) {
      return reply.code(404).send({ error: "Document not found" });
    }

    if (query.format === "zip") {
      const archive = createZipArchive();
      appendDocumentToArchive({ archive, document });
      void archive.finalize();

      return reply
        .header("content-type", "application/zip")
        .header("content-disposition", `attachment; filename="${safeFilename(document.title)}.zip"`)
        .send(archive);
    }

    if (query.format === "docx") {
      const archive = createDocxArchive(document);
      void archive.finalize();

      return reply
        .header("content-type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        .header("content-disposition", `attachment; filename="${safeFilename(document.title)}.docx"`)
        .send(archive);
    }

    if (query.format === "pdf") {
      return reply
        .header("content-type", "application/pdf")
        .header("content-disposition", `attachment; filename="${safeFilename(document.title)}.pdf"`)
        .send(documentPdf(document));
    }

    const body = query.format === "md" ? documentMarkdown(document) : documentText(document);
    const contentType = query.format === "md" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8";

    return reply
      .header("content-type", contentType)
      .header("content-disposition", `attachment; filename="${safeFilename(document.title)}.${query.format}"`)
      .send(body);
  });

  app.get("/folders/:id/export", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParamsSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "FOLDER", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const folder = await prisma.folder.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!folder) {
      return reply.code(404).send({ error: "Folder not found" });
    }

    const folderIds = await collectFolderTreeIds(folder.id);
    const documents = await prisma.document.findMany({
      where: { folderId: { in: folderIds }, deletedAt: null },
      include: { attachments: { where: { deletedAt: null } } },
      orderBy: { title: "asc" },
    });

    const archive = createZipArchive();

    for (const document of documents) {
      appendDocumentToArchive({ archive, document, basePath: safeFilename(folder.name) });
    }

    void archive.finalize();

    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="${safeFilename(folder.name)}.zip"`)
      .send(archive);
  });

  app.get("/spaces/:id/export", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParamsSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "SPACE", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const space = await prisma.space.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!space) {
      return reply.code(404).send({ error: "Space not found" });
    }

    const documents = await prisma.document.findMany({
      where: { spaceId: space.id, deletedAt: null },
      include: { attachments: { where: { deletedAt: null } } },
      orderBy: { title: "asc" },
    });

    const archive = createZipArchive();

    for (const document of documents) {
      appendDocumentToArchive({ archive, document, basePath: safeFilename(space.name) });
    }

    void archive.finalize();

    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="${safeFilename(space.name)}.zip"`)
      .send(archive);
  });
}

async function collectFolderTreeIds(rootFolderId: string) {
  const collected = new Set<string>([rootFolderId]);
  let frontier = [rootFolderId];

  while (frontier.length > 0) {
    const children = await prisma.folder.findMany({
      where: { parentFolderId: { in: frontier }, deletedAt: null },
      select: { id: true },
    });
    frontier = children.map((child) => child.id).filter((id) => !collected.has(id));

    for (const id of frontier) {
      collected.add(id);
    }
  }

  return [...collected];
}
