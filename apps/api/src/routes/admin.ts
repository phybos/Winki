import type { FastifyInstance } from "fastify";
import type { Prisma } from "@winki/db";
import { z } from "zod";
import { restoreArchivedItem } from "../lib/archive.js";
import { requireSuperadmin } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { prisma } from "../lib/prisma.js";
import { rebuildSearchIndex } from "../lib/search.js";
import { purgeExpiredTrash } from "../jobs/retention.js";
import { getPreferencesPolicy, preferencesPolicySchema } from "./preferences.js";

const retentionSchema = z.object({
  days: z.number().int().min(1).max(3650),
});

const securitySettingsSchema = z.object({
  requireTwoFactorForAdmins: z.boolean().default(false),
  requireEmailVerification: z.boolean().default(true),
  maxUploadMb: z.number().int().min(1).max(10240).default(100),
  maxExportMb: z.number().int().min(1).max(10240).default(500),
});

const updateUserSchema = z.object({
  role: z.enum(["SUPERADMIN", "ADMIN", "USER"]).optional(),
  disabled: z.boolean().optional(),
});

const auditLogQuerySchema = z.object({
  action: z.string().min(1).max(120).optional(),
  actorUserId: z.string().min(1).optional(),
  targetType: z.string().min(1).max(80).optional(),
  targetId: z.string().min(1).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const userParamsSchema = z.object({
  id: z.string().min(1),
});

const trashParamsSchema = z.object({
  id: z.string().min(1),
});

export async function adminRoutes(app: FastifyInstance) {
  app.get("/admin/users", { preHandler: requireSuperadmin }, async () => {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        login: true,
        displayName: true,
        role: true,
        emailVerifiedAt: true,
        twoFactorEnabled: true,
        disabledAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return { users };
  });

  app.patch("/admin/users/:id", { preHandler: requireSuperadmin }, async (request, reply) => {
    const params = userParamsSchema.parse(request.params);
    const body = updateUserSchema.parse(request.body);

    if (params.id === request.user!.id && body.disabled) {
      return reply.code(400).send({ error: "You cannot disable your own account" });
    }

    const user = await prisma.user.update({
      where: { id: params.id },
      data: {
        role: body.role,
        disabledAt:
          typeof body.disabled === "boolean"
            ? body.disabled
              ? new Date()
              : null
            : undefined,
      },
      select: {
        id: true,
        email: true,
        login: true,
        displayName: true,
        role: true,
        emailVerifiedAt: true,
        twoFactorEnabled: true,
        disabledAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "admin.user_updated",
      targetType: "USER",
      targetId: user.id,
      metadata: {
        role: body.role,
        disabled: body.disabled,
      },
    });

    return { user };
  });

  app.get("/admin/audit-logs", { preHandler: requireSuperadmin }, async (request) => {
    const query = auditLogQuerySchema.parse(request.query);
    const where: Prisma.ActivityLogWhereInput = {
      action: query.action,
      actorUserId: query.actorUserId,
      targetType: query.targetType,
      targetId: query.targetId,
      createdAt:
        query.from || query.to
          ? {
              gte: query.from,
              lte: query.to,
            }
          : undefined,
    };

    const logs = await prisma.activityLog.findMany({
      where,
      cursor: query.cursor ? { id: query.cursor } : undefined,
      skip: query.cursor ? 1 : 0,
      take: query.limit + 1,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        actorUser: {
          select: {
            id: true,
            email: true,
            login: true,
            displayName: true,
            role: true,
          },
        },
      },
    });

    const hasMore = logs.length > query.limit;
    const items = hasMore ? logs.slice(0, query.limit) : logs;

    return {
      logs: items,
      nextCursor: hasMore ? items[items.length - 1]?.id : null,
    };
  });

  app.get("/admin/settings/archive-retention", { preHandler: requireSuperadmin }, async () => {
    const setting = await prisma.appSetting.findUnique({
      where: { key: "archive.retention_days" },
    });

    return { days: setting?.value ?? 30 };
  });

  app.put("/admin/settings/archive-retention", { preHandler: requireSuperadmin }, async (request) => {
    const body = retentionSchema.parse(request.body);

    await prisma.appSetting.upsert({
      where: { key: "archive.retention_days" },
      update: { value: body.days },
      create: { key: "archive.retention_days", value: body.days },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "admin.archive_retention_updated",
      targetType: "setting",
      targetId: "archive.retention_days",
      metadata: { days: body.days },
    });

    return { ok: true, days: body.days };
  });

  app.get("/admin/settings/security", { preHandler: requireSuperadmin }, async () => {
    const setting = await prisma.appSetting.findUnique({
      where: { key: "security.policy" },
    });

    const parsed = securitySettingsSchema.parse(setting?.value ?? {});
    return { settings: parsed };
  });

  app.put("/admin/settings/security", { preHandler: requireSuperadmin }, async (request) => {
    const body = securitySettingsSchema.parse(request.body);

    await prisma.appSetting.upsert({
      where: { key: "security.policy" },
      update: { value: body as Prisma.InputJsonValue },
      create: { key: "security.policy", value: body as Prisma.InputJsonValue },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "admin.security_policy_updated",
      targetType: "setting",
      targetId: "security.policy",
      metadata: body,
    });

    return { ok: true, settings: body };
  });

  app.get("/admin/settings/preferences", { preHandler: requireSuperadmin }, async () => {
    const policy = await getPreferencesPolicy();
    return { policy };
  });

  app.put("/admin/settings/preferences", { preHandler: requireSuperadmin }, async (request) => {
    const body = preferencesPolicySchema.parse(request.body);

    await prisma.appSetting.upsert({
      where: { key: "preferences.policy" },
      update: { value: body as Prisma.InputJsonValue },
      create: { key: "preferences.policy", value: body as Prisma.InputJsonValue },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "admin.preferences_policy_updated",
      targetType: "setting",
      targetId: "preferences.policy",
      metadata: body,
    });

    return { ok: true, policy: body };
  });

  app.post("/admin/search/reindex", { preHandler: requireSuperadmin }, async (request) => {
    const indexed = await rebuildSearchIndex();

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "admin.search_reindexed",
      targetType: "SEARCH",
      targetId: "global",
      metadata: indexed,
    });

    return { ok: true, indexed };
  });

  app.post("/admin/trash/purge-expired", { preHandler: requireSuperadmin }, async (request) => {
    const result = await purgeExpiredTrash();

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "admin.trash_purge_expired",
      targetType: "TRASH",
      targetId: "expired",
      metadata: result,
    });

    return { ok: true, ...result };
  });

  app.get("/admin/trash", { preHandler: requireSuperadmin }, async () => {
    const items = await prisma.trashItem.findMany({
      where: {
        restoredAt: null,
        purgedAt: null,
      },
      orderBy: { deletedAt: "desc" },
      take: 100,
    });

    return { items };
  });

  app.post("/admin/trash/:id/restore", { preHandler: requireSuperadmin }, async (request) => {
    const params = trashParamsSchema.parse(request.params);
    const trashItem = await restoreArchivedItem(params.id);

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "archive.restored",
      targetType: trashItem.itemType,
      targetId: trashItem.itemId,
      metadata: { trashItemId: trashItem.id },
    });

    return { ok: true, trashItem };
  });
}
