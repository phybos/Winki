import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "./prisma.js";
import { verifyAccessToken } from "./tokens.js";

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;

  if (!token) {
    return reply.code(401).send({ error: "Missing bearer token" });
  }

  try {
    const payload = await verifyAccessToken(token);
    const session = await prisma.session.findFirst({
      where: {
        id: payload.sid,
        userId: payload.sub,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: { user: true },
    });

    if (!session || session.user.disabledAt) {
      return reply.code(401).send({ error: "Invalid session" });
    }

    request.user = {
      id: session.user.id,
      email: session.user.email,
      login: session.user.login,
      role: session.user.role,
      sessionId: session.id,
    };
  } catch {
    return reply.code(401).send({ error: "Invalid bearer token" });
  }
}

export async function requireSuperadmin(request: FastifyRequest, reply: FastifyReply) {
  await requireAuth(request, reply);

  if (reply.sent) {
    return;
  }

  if (request.user?.role !== "SUPERADMIN") {
    return reply.code(403).send({ error: "Superadmin access required" });
  }
}
