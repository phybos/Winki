import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { canPerform } from "../lib/permissions.js";
import { prisma } from "../lib/prisma.js";

const permissionActionSchema = z.enum([
  "VIEW",
  "COMMENT",
  "CREATE",
  "EDIT",
  "DELETE",
  "PUBLISH",
  "MANAGE_ACCESS",
  "MANAGE_STRUCTURE",
]);

const permissionTargetTypeSchema = z.enum(["SPACE", "FOLDER", "DOCUMENT", "ATTACHMENT"]);
const systemRoleSchema = z.enum(["SUPERADMIN", "ADMIN", "USER"]);

const listPermissionsSchema = z.object({
  targetType: permissionTargetTypeSchema,
  targetId: z.string().min(1),
});

const upsertPermissionSchema = z
  .object({
    targetType: permissionTargetTypeSchema,
    targetId: z.string().min(1),
    action: permissionActionSchema,
    userId: z.string().min(1).optional(),
    role: systemRoleSchema.optional(),
    allow: z.boolean().default(true),
  })
  .refine((value) => Boolean(value.userId) !== Boolean(value.role), {
    message: "Provide either userId or role",
    path: ["userId"],
  });

const deletePermissionSchema = z.object({
  id: z.string().min(1),
});

export async function permissionRoutes(app: FastifyInstance) {
  app.get("/permissions", { preHandler: requireAuth }, async (request, reply) => {
    const query = listPermissionsSchema.parse(request.query);
    const allowed = await canPerform(request.user!, "MANAGE_ACCESS", {
      type: query.targetType,
      id: query.targetId,
    });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const permissions = await prisma.permission.findMany({
      where: {
        targetType: query.targetType,
        targetId: query.targetId,
      },
      orderBy: { createdAt: "desc" },
    });

    return { permissions };
  });

  app.put("/permissions", { preHandler: requireAuth }, async (request, reply) => {
    const body = upsertPermissionSchema.parse(request.body);
    const allowed = await canPerform(request.user!, "MANAGE_ACCESS", {
      type: body.targetType,
      id: body.targetId,
    });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    const existingPermission = await prisma.permission.findFirst({
      where: {
        targetType: body.targetType,
        targetId: body.targetId,
        action: body.action,
        userId: body.userId ?? null,
        role: body.role ?? null,
      },
    });

    const permission = existingPermission
      ? await prisma.permission.update({
          where: { id: existingPermission.id },
          data: {
            allow: body.allow,
            createdBy: request.user!.id,
          },
        })
      : await prisma.permission.create({
          data: {
            targetType: body.targetType,
            targetId: body.targetId,
            action: body.action,
            userId: body.userId,
            role: body.role,
            allow: body.allow,
            createdBy: request.user!.id,
          },
        });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: existingPermission ? "permission.updated" : "permission.created",
      targetType: body.targetType,
      targetId: body.targetId,
      metadata: {
        permissionId: permission.id,
        permissionAction: body.action,
        userId: body.userId,
        role: body.role,
        allow: body.allow,
      },
    });

    return { permission };
  });

  app.delete("/permissions/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = deletePermissionSchema.parse(request.params);
    const permission = await prisma.permission.findUnique({
      where: { id: params.id },
    });

    if (!permission) {
      return reply.code(404).send({ error: "Permission not found" });
    }

    const allowed = await canPerform(request.user!, "MANAGE_ACCESS", {
      type: permission.targetType,
      id: permission.targetId,
    });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    await prisma.permission.delete({
      where: { id: permission.id },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "permission.deleted",
      targetType: permission.targetType,
      targetId: permission.targetId,
      metadata: {
        permissionId: permission.id,
        permissionAction: permission.action,
        userId: permission.userId,
        role: permission.role,
      },
    });

    return { ok: true };
  });
}
