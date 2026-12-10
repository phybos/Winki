import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { archiveItem } from "../lib/archive.js";
import { requireAuth } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { canPerform } from "../lib/permissions.js";
import { prisma } from "../lib/prisma.js";
import { markSearchIndexDeleted, upsertSearchIndex } from "../lib/search.js";

const slugSchema = z.string().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const createSpaceSchema = z.object({
  name: z.string().min(1).max(120),
  slug: slugSchema,
  description: z.string().max(500).optional(),
});

const updateSpaceSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  slug: slugSchema.optional(),
  description: z.string().max(500).nullable().optional(),
});

const createFolderSchema = z.object({
  name: z.string().min(1).max(120),
  slug: slugSchema,
  parentFolderId: z.string().optional(),
  position: z.number().int().default(0),
});

const updateFolderSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  slug: slugSchema.optional(),
  parentFolderId: z.string().nullable().optional(),
  position: z.number().int().optional(),
});

const createDocumentSchema = z.object({
  title: z.string().min(1).max(180),
  slug: slugSchema,
  folderId: z.string().optional(),
  description: z.string().max(500).optional(),
  tags: z.array(z.string().min(1).max(40)).default([]),
  contentMarkdown: z.string().default(""),
});

const updateDocumentSchema = z.object({
  title: z.string().min(1).max(180).optional(),
  slug: slugSchema.optional(),
  folderId: z.string().nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  tags: z.array(z.string().min(1).max(40)).optional(),
  contentMarkdown: z.string().optional(),
  published: z.boolean().optional(),
});

const autosaveDocumentSchema = z.object({
  title: z.string().min(1).max(180).optional(),
  contentMarkdown: z.string(),
  baseVersion: z.number().int().positive().optional(),
});

const targetIdSchema = z.object({
  id: z.string().min(1),
});

const versionParamsSchema = z.object({
  id: z.string().min(1),
  version: z.coerce.number().int().positive(),
});

const spaceIdSchema = z.object({
  spaceId: z.string().min(1),
});

export async function contentRoutes(app: FastifyInstance) {
  app.get("/spaces", { preHandler: requireAuth }, async (request) => {
    const spaces = await prisma.space.findMany({
      where:
        request.user!.role === "SUPERADMIN" || request.user!.role === "ADMIN"
          ? { deletedAt: null }
          : {
              deletedAt: null,
              OR: [
                { ownerId: request.user!.id },
                {
                  id: {
                    in: await permittedTargetIds(request.user!.id, request.user!.role, "SPACE", "VIEW"),
                  },
                },
              ],
            },
      orderBy: { name: "asc" },
    });

    return { spaces };
  });

  app.post("/spaces", { preHandler: requireAuth }, async (request, reply) => {
    const body = createSpaceSchema.parse(request.body);

    if (request.user!.role === "USER") {
      return reply.code(403).send({ error: "Only admins can create spaces" });
    }

    const space = await prisma.space.create({
      data: {
        ...body,
        ownerId: request.user!.id,
      },
    });

    await upsertSearchIndex({
      targetType: "SPACE",
      targetId: space.id,
      title: space.name,
      body: space.description ?? "",
      spaceId: space.id,
      ownerUserId: space.ownerId,
      targetCreatedAt: space.createdAt,
      targetUpdatedAt: space.updatedAt,
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "space.created",
      targetType: "SPACE",
      targetId: space.id,
    });

    return reply.code(201).send({ space });
  });

  app.patch("/spaces/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const body = updateSpaceSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "EDIT", { type: "SPACE", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const current = await prisma.space.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!current) {
      return reply.code(404).send({ error: "Space not found" });
    }

    if (body.slug && body.slug !== current.slug) {
      const duplicate = await prisma.space.findUnique({
        where: { slug: body.slug },
      });

      if (duplicate) {
        return reply.code(409).send({ error: "Space slug is already used" });
      }
    }

    const space = await prisma.space.update({
      where: { id: current.id },
      data: {
        name: body.name,
        slug: body.slug,
        description: body.description,
      },
    });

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

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "space.updated",
      targetType: "SPACE",
      targetId: space.id,
      metadata: body,
    });

    return { space };
  });

  app.get("/spaces/:spaceId/tree", { preHandler: requireAuth }, async (request, reply) => {
    const params = spaceIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "SPACE", id: params.spaceId });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const [space, folders, documents] = await Promise.all([
      prisma.space.findFirst({ where: { id: params.spaceId, deletedAt: null } }),
      prisma.folder.findMany({
        where: { spaceId: params.spaceId, deletedAt: null },
        orderBy: [{ parentFolderId: "asc" }, { position: "asc" }, { name: "asc" }],
      }),
      prisma.document.findMany({
        where: { spaceId: params.spaceId, deletedAt: null },
        orderBy: [{ folderId: "asc" }, { title: "asc" }],
      }),
    ]);

    if (!space) {
      return reply.code(404).send({ error: "Space not found" });
    }

    return { space, folders, documents };
  });

  app.post("/spaces/:spaceId/folders", { preHandler: requireAuth }, async (request, reply) => {
    const params = spaceIdSchema.parse(request.params);
    const body = createFolderSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "CREATE", { type: "SPACE", id: params.spaceId });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const folder = await prisma.folder.create({
      data: {
        name: body.name,
        slug: body.slug,
        parentFolderId: body.parentFolderId,
        position: body.position,
        spaceId: params.spaceId,
        createdById: request.user!.id,
      },
    });

    await upsertSearchIndex({
      targetType: "FOLDER",
      targetId: folder.id,
      title: folder.name,
      spaceId: folder.spaceId,
      folderId: folder.id,
      ownerUserId: folder.createdById,
      targetCreatedAt: folder.createdAt,
      targetUpdatedAt: folder.updatedAt,
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "folder.created",
      targetType: "FOLDER",
      targetId: folder.id,
      metadata: { spaceId: params.spaceId },
    });

    return reply.code(201).send({ folder });
  });

  app.patch("/folders/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const body = updateFolderSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "EDIT", { type: "FOLDER", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const current = await prisma.folder.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!current) {
      return reply.code(404).send({ error: "Folder not found" });
    }

    const nextParentFolderId = body.parentFolderId === undefined ? current.parentFolderId : body.parentFolderId;

    if (nextParentFolderId === current.id) {
      return reply.code(400).send({ error: "Folder cannot be moved into itself" });
    }

    if (nextParentFolderId) {
      const parent = await prisma.folder.findFirst({
        where: { id: nextParentFolderId, spaceId: current.spaceId, deletedAt: null },
      });

      if (!parent) {
        return reply.code(404).send({ error: "Parent folder not found" });
      }

      const descendants = await collectFolderTreeIds(current.id);
      if (descendants.includes(nextParentFolderId)) {
        return reply.code(400).send({ error: "Folder cannot be moved into its descendant" });
      }
    }

    const nextSlug = body.slug ?? current.slug;
    const duplicate = await prisma.folder.findFirst({
      where: {
        id: { not: current.id },
        spaceId: current.spaceId,
        parentFolderId: nextParentFolderId,
        slug: nextSlug,
        deletedAt: null,
      },
    });

    if (duplicate) {
      return reply.code(409).send({ error: "Folder slug is already used in this location" });
    }

    const folder = await prisma.folder.update({
      where: { id: current.id },
      data: {
        name: body.name,
        slug: body.slug,
        parentFolderId: body.parentFolderId,
        position: body.position,
      },
    });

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

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "folder.updated",
      targetType: "FOLDER",
      targetId: folder.id,
      metadata: body,
    });

    return { folder };
  });

  app.post("/spaces/:spaceId/documents", { preHandler: requireAuth }, async (request, reply) => {
    const params = spaceIdSchema.parse(request.params);
    const body = createDocumentSchema.parse(request.body);
    const allowed = body.folderId
      ? await canPerform(request.user!, "CREATE", { type: "FOLDER", id: body.folderId })
      : await canPerform(request.user!, "CREATE", { type: "SPACE", id: params.spaceId });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const document = await prisma.document.create({
      data: {
        title: body.title,
        slug: body.slug,
        description: body.description,
        tags: body.tags,
        contentMarkdown: body.contentMarkdown,
        folderId: body.folderId,
        spaceId: params.spaceId,
        createdById: request.user!.id,
        versions: {
          create: {
            version: 1,
            title: body.title,
            contentMarkdown: body.contentMarkdown,
            authorId: request.user!.id,
          },
        },
      },
    });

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
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.created",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: { spaceId: params.spaceId, folderId: body.folderId },
    });

    return reply.code(201).send({ document });
  });

  app.get("/documents/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const document = await prisma.document.findFirst({
      where: { id: params.id, deletedAt: null },
      include: {
        attachments: { where: { deletedAt: null } },
        versions: { orderBy: { version: "desc" }, take: 10 },
      },
    });

    if (!document) {
      return reply.code(404).send({ error: "Document not found" });
    }

    return { document };
  });

  app.patch("/documents/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const body = updateDocumentSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const current = await prisma.document.findFirst({
      where: { id: params.id, deletedAt: null },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });

    if (!current) {
      return reply.code(404).send({ error: "Document not found" });
    }

    const nextVersion = (current.versions[0]?.version ?? 0) + 1;
    const contentChanged =
      typeof body.contentMarkdown === "string" && body.contentMarkdown !== current.contentMarkdown;
    const titleChanged = typeof body.title === "string" && body.title !== current.title;
    const nextFolderId = body.folderId === undefined ? current.folderId : body.folderId;

    if (nextFolderId) {
      const targetFolder = await prisma.folder.findFirst({
        where: { id: nextFolderId, spaceId: current.spaceId, deletedAt: null },
      });

      if (!targetFolder) {
        return reply.code(404).send({ error: "Target folder not found" });
      }

      const canCreateInTarget = await canPerform(request.user!, "CREATE", { type: "FOLDER", id: nextFolderId });
      if (!canCreateInTarget) {
        return reply.code(403).send({ error: "Access denied for target folder" });
      }
    } else if (body.folderId === null) {
      const canCreateInSpace = await canPerform(request.user!, "CREATE", { type: "SPACE", id: current.spaceId });
      if (!canCreateInSpace) {
        return reply.code(403).send({ error: "Access denied for target space" });
      }
    }

    const nextSlug = body.slug ?? current.slug;
    const duplicate = await prisma.document.findFirst({
      where: {
        id: { not: current.id },
        spaceId: current.spaceId,
        folderId: nextFolderId,
        slug: nextSlug,
        deletedAt: null,
      },
    });

    if (duplicate) {
      return reply.code(409).send({ error: "Document slug is already used in this location" });
    }

    const document = await prisma.document.update({
      where: { id: params.id },
      data: {
        title: body.title,
        slug: body.slug,
        folderId: body.folderId,
        description: body.description,
        tags: body.tags,
        contentMarkdown: body.contentMarkdown,
        publishedAt:
          typeof body.published === "boolean"
            ? body.published
              ? current.publishedAt ?? new Date()
              : null
            : undefined,
        versions:
          contentChanged || titleChanged
            ? {
                create: {
                  version: nextVersion,
                  title: body.title ?? current.title,
                  contentMarkdown: body.contentMarkdown ?? current.contentMarkdown,
                  authorId: request.user!.id,
                },
              }
            : undefined,
      },
    });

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

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.updated",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: {
        version: contentChanged || titleChanged ? nextVersion : undefined,
        moved: body.folderId !== undefined ? { from: current.folderId, to: body.folderId } : undefined,
      },
    });

    return { document };
  });

  app.delete("/documents/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "DELETE", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const document = await prisma.document.update({
      where: { id: params.id },
      data: { deletedAt: new Date() },
    });

    const trashItem = await archiveItem({
      itemType: "DOCUMENT",
      itemId: document.id,
      deletedByUserId: request.user!.id,
      metadata: { title: document.title, spaceId: document.spaceId, folderId: document.folderId },
    });

    await markSearchIndexDeleted({
      targetType: "DOCUMENT",
      targetId: document.id,
      documentIds: [document.id],
      deletedAt: document.deletedAt ?? new Date(),
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.deleted",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: { trashItemId: trashItem.id },
    });

    return { ok: true, trashItem };
  });

  app.get("/documents/:id/draft", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const draft = await prisma.documentDraft.findUnique({
      where: {
        documentId_userId: {
          documentId: params.id,
          userId: request.user!.id,
        },
      },
    });

    return { draft };
  });

  app.put("/documents/:id/draft", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const body = autosaveDocumentSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const document = await prisma.document.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!document) {
      return reply.code(404).send({ error: "Document not found" });
    }

    const draft = await prisma.documentDraft.upsert({
      where: {
        documentId_userId: {
          documentId: document.id,
          userId: request.user!.id,
        },
      },
      update: {
        title: body.title,
        contentMarkdown: body.contentMarkdown,
        baseVersion: body.baseVersion,
      },
      create: {
        documentId: document.id,
        userId: request.user!.id,
        title: body.title,
        contentMarkdown: body.contentMarkdown,
        baseVersion: body.baseVersion,
      },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.draft_autosaved",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: { draftId: draft.id, baseVersion: body.baseVersion },
    });

    return { draft };
  });

  app.post("/documents/:id/draft/publish", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const current = await prisma.document.findFirst({
      where: { id: params.id, deletedAt: null },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });

    if (!current) {
      return reply.code(404).send({ error: "Document not found" });
    }

    const draft = await prisma.documentDraft.findUnique({
      where: {
        documentId_userId: {
          documentId: current.id,
          userId: request.user!.id,
        },
      },
    });

    if (!draft) {
      return reply.code(404).send({ error: "Draft not found" });
    }

    const nextVersion = (current.versions[0]?.version ?? 0) + 1;
    const document = await prisma.$transaction(async (tx) => {
      const updated = await tx.document.update({
        where: { id: current.id },
        data: {
          title: draft.title ?? current.title,
          contentMarkdown: draft.contentMarkdown,
          versions: {
            create: {
              version: nextVersion,
              title: draft.title ?? current.title,
              contentMarkdown: draft.contentMarkdown,
              source: "draft",
              authorId: request.user!.id,
            },
          },
        },
      });

      await tx.documentDraft.delete({
        where: { id: draft.id },
      });

      return updated;
    });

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

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.draft_published",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: { draftId: draft.id, version: nextVersion, baseVersion: draft.baseVersion },
    });

    return { document, version: nextVersion };
  });

  app.delete("/documents/:id/draft", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const draft = await prisma.documentDraft.findUnique({
      where: {
        documentId_userId: {
          documentId: params.id,
          userId: request.user!.id,
        },
      },
    });

    if (!draft) {
      return { ok: true };
    }

    await prisma.documentDraft.delete({
      where: { id: draft.id },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.draft_discarded",
      targetType: "DOCUMENT",
      targetId: params.id,
      metadata: { draftId: draft.id, baseVersion: draft.baseVersion },
    });

    return { ok: true };
  });

  app.get("/documents/:id/versions", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const versions = await prisma.documentVersion.findMany({
      where: { documentId: params.id },
      orderBy: { version: "desc" },
    });

    return { versions };
  });

  app.post("/documents/:id/versions/:version/rollback", { preHandler: requireAuth }, async (request, reply) => {
    const params = versionParamsSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "EDIT", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const [document, version] = await Promise.all([
      prisma.document.findFirst({
        where: { id: params.id, deletedAt: null },
        include: { versions: { orderBy: { version: "desc" }, take: 1 } },
      }),
      prisma.documentVersion.findUnique({
        where: {
          documentId_version: {
            documentId: params.id,
            version: params.version,
          },
        },
      }),
    ]);

    if (!document || !version) {
      return reply.code(404).send({ error: "Document version not found" });
    }

    const nextVersion = (document.versions[0]?.version ?? 0) + 1;
    const updatedDocument = await prisma.document.update({
      where: { id: document.id },
      data: {
        title: version.title,
        contentMarkdown: version.contentMarkdown,
        versions: {
          create: {
            version: nextVersion,
            title: version.title,
            contentMarkdown: version.contentMarkdown,
            source: "rollback",
            authorId: request.user!.id,
          },
        },
      },
    });

    await upsertSearchIndex({
      targetType: "DOCUMENT",
      targetId: updatedDocument.id,
      title: updatedDocument.title,
      body: `${updatedDocument.description ?? ""}\n${updatedDocument.contentMarkdown}`,
      tags: updatedDocument.tags,
      spaceId: updatedDocument.spaceId,
      folderId: updatedDocument.folderId,
      documentId: updatedDocument.id,
      ownerUserId: updatedDocument.createdById,
      targetCreatedAt: updatedDocument.createdAt,
      targetUpdatedAt: updatedDocument.updatedAt,
      deletedAt: updatedDocument.deletedAt,
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "document.version_rolled_back",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: { fromVersion: params.version, createdVersion: nextVersion },
    });

    return { document: updatedDocument, version: nextVersion };
  });

  app.delete("/folders/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "DELETE", { type: "FOLDER", id: params.id });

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
    const now = new Date();

    await prisma.$transaction([
      prisma.folder.updateMany({
        where: { id: { in: folderIds } },
        data: { deletedAt: now },
      }),
      prisma.document.updateMany({
        where: { folderId: { in: folderIds }, deletedAt: null },
        data: { deletedAt: now },
      }),
    ]);

    const trashItem = await archiveItem({
      itemType: "FOLDER",
      itemId: folder.id,
      deletedByUserId: request.user!.id,
      metadata: { name: folder.name, spaceId: folder.spaceId, childFolderCount: folderIds.length - 1 },
    });

    await markSearchIndexDeleted({
      targetType: "FOLDER",
      targetId: folder.id,
      folderIds,
      deletedAt: now,
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "folder.deleted",
      targetType: "FOLDER",
      targetId: folder.id,
      metadata: { trashItemId: trashItem.id, childFolderCount: folderIds.length - 1 },
    });

    return { ok: true, trashItem };
  });

  app.delete("/spaces/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = targetIdSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "DELETE", { type: "SPACE", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const space = await prisma.space.findFirst({
      where: { id: params.id, deletedAt: null },
    });

    if (!space) {
      return reply.code(404).send({ error: "Space not found" });
    }

    const now = new Date();
    await prisma.$transaction([
      prisma.space.update({ where: { id: space.id }, data: { deletedAt: now } }),
      prisma.folder.updateMany({ where: { spaceId: space.id, deletedAt: null }, data: { deletedAt: now } }),
      prisma.document.updateMany({ where: { spaceId: space.id, deletedAt: null }, data: { deletedAt: now } }),
      prisma.attachment.updateMany({ where: { spaceId: space.id, deletedAt: null }, data: { deletedAt: now } }),
    ]);

    const trashItem = await archiveItem({
      itemType: "SPACE",
      itemId: space.id,
      deletedByUserId: request.user!.id,
      metadata: { name: space.name, slug: space.slug },
    });

    await markSearchIndexDeleted({
      targetType: "SPACE",
      targetId: space.id,
      spaceId: space.id,
      deletedAt: now,
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "space.deleted",
      targetType: "SPACE",
      targetId: space.id,
      metadata: { trashItemId: trashItem.id },
    });

    return { ok: true, trashItem };
  });
}

async function permittedTargetIds(
  userId: string,
  role: string,
  targetType: "SPACE",
  action: "VIEW",
) {
  const permissions = await prisma.permission.findMany({
    where: {
      targetType,
      action,
      allow: true,
      OR: [{ userId }, { role: role as never }],
    },
    select: { targetId: true },
  });

  return permissions.map((permission) => permission.targetId);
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
