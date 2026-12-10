import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../lib/auth.js";
import { canPerform } from "../lib/permissions.js";
import { prisma } from "../lib/prisma.js";

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  type: z.enum(["SPACE", "FOLDER", "DOCUMENT", "ATTACHMENT"]).optional(),
  spaceId: z.string().min(1).optional(),
  authorId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export async function searchRoutes(app: FastifyInstance) {
  app.get("/search", { preHandler: requireAuth }, async (request) => {
    const query = searchQuerySchema.parse(request.query);
    const terms = splitSearchTerms(query.q);

    const candidates = await prisma.searchIndex.findMany({
      where: {
        deletedAt: null,
        targetType: query.type,
        spaceId: query.spaceId,
        ownerUserId: query.authorId,
        AND: terms.map((term) => ({
          OR: [
            { title: { contains: term, mode: "insensitive" } },
            { body: { contains: term, mode: "insensitive" } },
            { tags: { has: term } },
          ],
        })),
      },
      orderBy: [{ targetUpdatedAt: "desc" }, { updatedAt: "desc" }],
      take: query.limit * 3,
    });

    const results = [];

    for (const candidate of candidates) {
      const allowed = await canPerform(request.user!, "VIEW", {
        type: candidate.targetType === "ATTACHMENT" ? "ATTACHMENT" : candidate.targetType,
        id: candidate.targetId,
      });

      if (allowed) {
        results.push({
          targetType: candidate.targetType,
          targetId: candidate.targetId,
          title: candidate.title,
          excerpt: excerpt(candidate.body, query.q),
          tags: candidate.tags,
          spaceId: candidate.spaceId,
          folderId: candidate.folderId,
          documentId: candidate.documentId,
          updatedAt: candidate.targetUpdatedAt ?? candidate.updatedAt,
        });
      }

      if (results.length >= query.limit) {
        break;
      }
    }

    return { results };
  });
}

function splitSearchTerms(query: string) {
  return query
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean);
}

function excerpt(body: string, query: string) {
  const normalizedBody = body.replace(/\s+/g, " ").trim();

  if (!normalizedBody) {
    return "";
  }

  const index = normalizedBody.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(index === -1 ? 0 : index - 80, 0);
  const end = Math.min(start + 220, normalizedBody.length);

  return normalizedBody.slice(start, end);
}
