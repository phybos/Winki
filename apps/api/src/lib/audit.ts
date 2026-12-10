import type { FastifyRequest } from "fastify";
import type { Prisma } from "@winki/db";
import { prisma } from "./prisma.js";

type AuditInput = {
  request?: FastifyRequest;
  actorUserId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
};

export async function writeAuditLog(input: AuditInput) {
  await prisma.activityLog.create({
    data: {
      actorType: input.actorUserId ? "USER" : "SYSTEM",
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      ipAddress: input.request?.ip,
      userAgent: input.request?.headers["user-agent"],
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}
