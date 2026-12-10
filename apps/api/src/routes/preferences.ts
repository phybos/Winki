import type { FastifyInstance } from "fastify";
import type { Prisma } from "@winki/db";
import { z } from "zod";
import { requireAuth } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { prisma } from "../lib/prisma.js";

const themeSchema = z.enum(["system", "light", "dark"]);
const densitySchema = z.enum(["compact", "comfortable", "spacious"]);

const preferencesSchema = z.object({
  theme: themeSchema.optional(),
  density: densitySchema.optional(),
  editorFontSize: z.number().int().min(10).max(40).optional(),
  toolbarConfig: z.record(z.string(), z.unknown()).optional(),
  quickActions: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
});

const preferencesPolicySchema = z
  .object({
    allowedThemes: z.array(themeSchema).min(1).default(["system", "light", "dark"]),
    allowedDensities: z.array(densitySchema).min(1).default(["compact", "comfortable", "spacious"]),
    editorFontSizeMin: z.number().int().min(10).max(40).default(12),
    editorFontSizeMax: z.number().int().min(10).max(40).default(24),
    allowCustomToolbar: z.boolean().default(true),
    allowQuickActions: z.boolean().default(true),
  })
  .refine((policy) => policy.editorFontSizeMin <= policy.editorFontSizeMax, {
    message: "editorFontSizeMin must be less than or equal to editorFontSizeMax",
    path: ["editorFontSizeMin"],
  });

const defaultPreferences = {
  theme: "dark",
  density: "comfortable",
  editorFontSize: 15,
  toolbarConfig: {},
  quickActions: [],
} as const;

export async function preferenceRoutes(app: FastifyInstance) {
  app.get("/me/preferences", { preHandler: requireAuth }, async (request) => {
    const [preferences, policy] = await Promise.all([
      prisma.userPreferences.findUnique({
        where: { userId: request.user!.id },
      }),
      getPreferencesPolicy(),
    ]);

    return {
      preferences: preferences
        ? {
            theme: preferences.theme,
            density: preferences.density,
            editorFontSize: preferences.editorFontSize,
            toolbarConfig: preferences.toolbarConfig,
            quickActions: preferences.quickActions,
          }
        : defaultPreferences,
      policy,
    };
  });

  app.put("/me/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const body = preferencesSchema.parse(request.body);
    const [current, policy] = await Promise.all([
      prisma.userPreferences.findUnique({
        where: { userId: request.user!.id },
      }),
      getPreferencesPolicy(),
    ]);

    const next = {
      theme: body.theme ?? current?.theme ?? defaultPreferences.theme,
      density: body.density ?? current?.density ?? defaultPreferences.density,
      editorFontSize: body.editorFontSize ?? current?.editorFontSize ?? defaultPreferences.editorFontSize,
      toolbarConfig: body.toolbarConfig ?? current?.toolbarConfig ?? defaultPreferences.toolbarConfig,
      quickActions: body.quickActions ?? current?.quickActions ?? defaultPreferences.quickActions,
    };

    if (!policy.allowedThemes.includes(next.theme as z.infer<typeof themeSchema>)) {
      return reply.code(400).send({ error: "Theme is disabled by policy" });
    }

    if (!policy.allowedDensities.includes(next.density as z.infer<typeof densitySchema>)) {
      return reply.code(400).send({ error: "Density is disabled by policy" });
    }

    if (next.editorFontSize < policy.editorFontSizeMin || next.editorFontSize > policy.editorFontSizeMax) {
      return reply.code(400).send({ error: "Editor font size is outside the allowed range" });
    }

    if (!policy.allowCustomToolbar && body.toolbarConfig !== undefined) {
      return reply.code(400).send({ error: "Toolbar customization is disabled by policy" });
    }

    if (!policy.allowQuickActions && body.quickActions !== undefined) {
      return reply.code(400).send({ error: "Quick actions are disabled by policy" });
    }

    const preferences = await prisma.userPreferences.upsert({
      where: { userId: request.user!.id },
      update: {
        theme: next.theme,
        density: next.density,
        editorFontSize: next.editorFontSize,
        toolbarConfig: next.toolbarConfig as Prisma.InputJsonValue,
        quickActions: next.quickActions as Prisma.InputJsonValue,
      },
      create: {
        userId: request.user!.id,
        theme: next.theme,
        density: next.density,
        editorFontSize: next.editorFontSize,
        toolbarConfig: next.toolbarConfig as Prisma.InputJsonValue,
        quickActions: next.quickActions as Prisma.InputJsonValue,
      },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "user.preferences_updated",
      targetType: "USER",
      targetId: request.user!.id,
      metadata: {
        theme: preferences.theme,
        density: preferences.density,
        editorFontSize: preferences.editorFontSize,
      },
    });

    return { preferences, policy };
  });
}

export async function getPreferencesPolicy() {
  const setting = await prisma.appSetting.findUnique({
    where: { key: "preferences.policy" },
  });

  return preferencesPolicySchema.parse(setting?.value ?? {});
}

export { preferencesPolicySchema };
