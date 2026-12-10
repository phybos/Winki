import argon2 from "argon2";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { generateSecret, generateURI, verify } from "otplib";
import { z } from "zod";
import { config } from "../config.js";
import { requireAuth } from "../lib/auth.js";
import { writeAuditLog } from "../lib/audit.js";
import { prisma } from "../lib/prisma.js";
import { addDays, createOpaqueToken, hashToken, signAccessToken } from "../lib/tokens.js";

const passwordSchema = z.string().min(10).max(256);

const registerSchema = z.object({
  email: z.string().email().toLowerCase(),
  nickname: z.string().min(1).max(80),
  password: passwordSchema,
});

const loginSchema = z.object({
  identifier: z.string().min(1),
  password: z.string().min(1),
  totpCode: z.string().length(6).optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(32),
});

const tokenSchema = z.object({
  token: z.string().min(32),
});

const resetPasswordSchema = z.object({
  token: z.string().min(32),
  password: passwordSchema,
});

const forgotPasswordSchema = z.object({
  identifier: z.string().min(1),
});

const verifyTotpSchema = z.object({
  code: z.string().length(6),
});

async function createSession(userId: string, request: FastifyRequest) {
  const refreshToken = createOpaqueToken();
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: hashToken(refreshToken),
      userAgent: request.headers["user-agent"],
      ipAddress: request.ip,
      expiresAt: addDays(new Date(), config.REFRESH_TOKEN_TTL_DAYS),
    },
  });

  return { session, refreshToken };
}

export async function authRoutes(app: FastifyInstance) {
  app.post("/auth/register", async (request, reply) => {
    const body = registerSchema.parse(request.body);
    const login = await uniqueLogin(body.nickname);
    const existingUser = await prisma.user.findFirst({
      where: {
        email: body.email,
      },
    });

    if (existingUser) {
      return reply.code(409).send({ error: "Email is already registered" });
    }

    const passwordHash = await argon2.hash(body.password);

    const user = await prisma.user.create({
      data: {
        email: body.email,
        login,
        displayName: body.nickname,
        emailVerifiedAt: new Date(),
        passwordHash,
        preferences: {
          create: { theme: "dark" },
        },
      },
    });

    await writeAuditLog({
      request,
      actorUserId: user.id,
      action: "auth.register",
      targetType: "user",
      targetId: user.id,
    });

    return reply.code(201).send({
      user: publicUser(user),
    });
  });

  app.post("/auth/login", async (request, reply) => {
    const body = loginSchema.parse(request.body);
    const user = await prisma.user.findFirst({
      where: {
        OR: [{ email: body.identifier.toLowerCase() }, { login: body.identifier }],
      },
    });

    if (!user || user.disabledAt) {
      await writeAuditLog({ request, action: "auth.login_failed", metadata: { reason: "missing_user" } });
      return reply.code(401).send({ error: "Invalid credentials" });
    }

    const passwordOk = await argon2.verify(user.passwordHash, body.password);
    if (!passwordOk) {
      await writeAuditLog({ request, actorUserId: user.id, action: "auth.login_failed", metadata: { reason: "bad_password" } });
      return reply.code(401).send({ error: "Invalid credentials" });
    }

    if (user.twoFactorEnabled) {
      if (!body.totpCode) {
        return reply.code(401).send({ error: "Two-factor code required", requiresTwoFactor: true });
      }

      const result = user.twoFactorSecret
        ? await verify({ token: body.totpCode, secret: user.twoFactorSecret })
        : { valid: false };

      if (!result.valid) {
        await writeAuditLog({ request, actorUserId: user.id, action: "auth.login_failed", metadata: { reason: "bad_totp" } });
        return reply.code(401).send({ error: "Invalid two-factor code", requiresTwoFactor: true });
      }
    }

    const { session, refreshToken } = await createSession(user.id, request);
    const accessToken = await signAccessToken({
      sub: user.id,
      sid: session.id,
      role: user.role,
    });

    await writeAuditLog({
      request,
      actorUserId: user.id,
      action: "auth.login",
      targetType: "session",
      targetId: session.id,
    });

    return {
      user: publicUser(user),
      accessToken,
      refreshToken,
      expiresIn: config.ACCESS_TOKEN_TTL_SECONDS,
    };
  });

  app.post("/auth/refresh", async (request, reply) => {
    const body = refreshSchema.parse(request.body);
    const session = await prisma.session.findFirst({
      where: {
        tokenHash: hashToken(body.refreshToken),
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: { user: true },
    });

    if (!session || session.user.disabledAt) {
      return reply.code(401).send({ error: "Invalid refresh token" });
    }

    const refreshToken = createOpaqueToken();
    const updatedSession = await prisma.session.update({
      where: { id: session.id },
      data: {
        tokenHash: hashToken(refreshToken),
        lastUsedAt: new Date(),
        expiresAt: addDays(new Date(), config.REFRESH_TOKEN_TTL_DAYS),
      },
    });

    const accessToken = await signAccessToken({
      sub: session.user.id,
      sid: updatedSession.id,
      role: session.user.role,
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: config.ACCESS_TOKEN_TTL_SECONDS,
    };
  });

  app.post("/auth/logout-all", { preHandler: requireAuth }, async (request) => {
    await prisma.session.updateMany({
      where: {
        userId: request.user!.id,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "auth.logout_all",
      targetType: "user",
      targetId: request.user!.id,
    });

    return { ok: true };
  });

  app.post("/auth/email/verify/request", { preHandler: requireAuth }, async (request) => {
    const token = createOpaqueToken();

    await prisma.emailVerificationToken.create({
      data: {
        userId: request.user!.id,
        tokenHash: hashToken(token),
        expiresAt: addDays(new Date(), 1),
      },
    });

    return {
      ok: true,
      token: config.NODE_ENV === "production" ? undefined : token,
    };
  });

  app.post("/auth/email/verify", async (request, reply) => {
    const body = tokenSchema.parse(request.body);
    const verification = await prisma.emailVerificationToken.findFirst({
      where: {
        tokenHash: hashToken(body.token),
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (!verification) {
      return reply.code(400).send({ error: "Invalid verification token" });
    }

    await prisma.$transaction([
      prisma.user.update({
        where: { id: verification.userId },
        data: { emailVerifiedAt: new Date() },
      }),
      prisma.emailVerificationToken.update({
        where: { id: verification.id },
        data: { usedAt: new Date() },
      }),
    ]);

    await writeAuditLog({
      request,
      actorUserId: verification.userId,
      action: "auth.email_verified",
      targetType: "user",
      targetId: verification.userId,
    });

    return { ok: true };
  });

  app.post("/auth/password/forgot", async (request) => {
    const body = forgotPasswordSchema.parse(request.body);
    const user = await prisma.user.findFirst({
      where: {
        OR: [{ email: body.identifier.toLowerCase() }, { login: body.identifier }],
      },
    });

    if (!user) {
      return { ok: true };
    }

    const token = createOpaqueToken();
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: addDays(new Date(), 1),
      },
    });

    await writeAuditLog({
      request,
      actorUserId: user.id,
      action: "auth.password_reset_requested",
      targetType: "user",
      targetId: user.id,
    });

    return {
      ok: true,
      token: config.NODE_ENV === "production" ? undefined : token,
    };
  });

  app.post("/auth/password/reset", async (request, reply) => {
    const body = resetPasswordSchema.parse(request.body);
    const reset = await prisma.passwordResetToken.findFirst({
      where: {
        tokenHash: hashToken(body.token),
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (!reset) {
      return reply.code(400).send({ error: "Invalid reset token" });
    }

    const passwordHash = await argon2.hash(body.password);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: reset.userId },
        data: { passwordHash },
      }),
      prisma.passwordResetToken.update({
        where: { id: reset.id },
        data: { usedAt: new Date() },
      }),
      prisma.session.updateMany({
        where: { userId: reset.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await writeAuditLog({
      request,
      actorUserId: reset.userId,
      action: "auth.password_reset_completed",
      targetType: "user",
      targetId: reset.userId,
    });

    return { ok: true };
  });

  app.post("/auth/2fa/setup", { preHandler: requireAuth }, async (request) => {
    const secret = generateSecret();
    await prisma.user.update({
      where: { id: request.user!.id },
      data: { twoFactorSecret: secret },
    });

    const otpauthUrl = generateURI({
      issuer: "Winki",
      label: request.user!.email,
      secret,
    });

    await writeAuditLog({
      request,
      actorUserId: request.user!.id,
      action: "auth.2fa_setup_requested",
      targetType: "user",
      targetId: request.user!.id,
    });

    return { secret, otpauthUrl };
  });

  app.post("/auth/2fa/verify", { preHandler: requireAuth }, async (request, reply) => {
    const body = verifyTotpSchema.parse(request.body);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: request.user!.id },
    });

    const result = user.twoFactorSecret
      ? await verify({ token: body.code, secret: user.twoFactorSecret })
      : { valid: false };

    if (!result.valid) {
      return reply.code(400).send({ error: "Invalid two-factor code" });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { twoFactorEnabled: true },
    });

    await writeAuditLog({
      request,
      actorUserId: user.id,
      action: "auth.2fa_enabled",
      targetType: "user",
      targetId: user.id,
    });

    return { ok: true };
  });

  app.get("/me", { preHandler: requireAuth }, async (request) => {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: request.user!.id },
      include: { preferences: true },
    });

    return { user: publicUser(user), preferences: user.preferences };
  });
}

function publicUser(user: {
  id: string;
  email: string;
  login: string;
  displayName: string;
  role: string;
  emailVerifiedAt: Date | null;
  twoFactorEnabled: boolean;
}) {
  return {
    id: user.id,
    email: user.email,
    login: user.login,
    displayName: user.displayName,
    role: user.role,
    emailVerified: Boolean(user.emailVerifiedAt),
    twoFactorEnabled: user.twoFactorEnabled,
  };
}

async function uniqueLogin(nickname: string) {
  const base =
    nickname
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || `user-${Date.now().toString(36)}`;

  for (let index = 0; index < 1000; index += 1) {
    const login = index === 0 ? base : `${base}-${index + 1}`;
    const existing = await prisma.user.findUnique({
      where: { login },
      select: { id: true },
    });

    if (!existing) {
      return login;
    }
  }

  return `${base}-${Date.now().toString(36)}`.slice(0, 32);
}
