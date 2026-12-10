import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireSuperadmin } from "../lib/auth.js";
import { canPerform } from "../lib/permissions.js";
import { realtimeParticipants, realtimeStats } from "../lib/realtime.js";

const documentParamsSchema = z.object({
  id: z.string().min(1),
});

export async function realtimeRoutes(app: FastifyInstance) {
  app.get("/documents/:id/realtime/presence", { preHandler: requireAuth }, async (request, reply) => {
    const params = documentParamsSchema.parse(request.params);
    const allowed = await canPerform(request.user!, "VIEW", { type: "DOCUMENT", id: params.id });

    if (!allowed) {
      return reply.code(403).send({ error: "Access denied" });
    }

    return {
      documentId: params.id,
      participants: realtimeParticipants(params.id),
    };
  });

  app.get("/admin/realtime", { preHandler: requireSuperadmin }, async () => {
    return {
      realtime: realtimeStats(),
    };
  });
}
