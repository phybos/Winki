import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { ZodError } from "zod";
import { config } from "./config.js";
import { adminRoutes } from "./routes/admin.js";
import { attachmentRoutes } from "./routes/attachments.js";
import { authRoutes } from "./routes/auth.js";
import { contentRoutes } from "./routes/content.js";
import { exportRoutes } from "./routes/exports.js";
import { healthRoutes } from "./routes/health.js";
import { permissionRoutes } from "./routes/permissions.js";
import { preferenceRoutes } from "./routes/preferences.js";
import { realtimeRoutes } from "./routes/realtime.js";
import { searchRoutes } from "./routes/search.js";
import { shareRoutes } from "./routes/shares.js";
import { registerRealtime } from "./lib/realtime.js";

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === "development" ? "info" : "warn",
    },
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);

    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: "Validation failed",
        issues: error.issues,
      });
    }

    return reply.code(500).send({ error: "Internal server error" });
  });

  await app.register(helmet);
  await app.register(cors, {
    origin: config.APP_URL,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  await app.register(rateLimit, {
    max: config.RATE_LIMIT_MAX,
    timeWindow: config.RATE_LIMIT_WINDOW,
  });
  await app.register(multipart, {
    limits: {
      fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
      files: 1,
    },
  });

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(contentRoutes);
  await app.register(attachmentRoutes);
  await app.register(exportRoutes);
  await app.register(permissionRoutes);
  await app.register(preferenceRoutes);
  await app.register(realtimeRoutes);
  await app.register(searchRoutes);
  await app.register(shareRoutes);
  await app.register(adminRoutes);
  registerRealtime(app);

  return app;
}
