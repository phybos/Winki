import argon2 from "argon2";
import { PrismaClient, SystemRole } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await argon2.hash("ChangeMe123!");

  const admin = await prisma.user.upsert({
    where: { email: "admin@winki.local" },
    update: {},
    create: {
      email: "admin@winki.local",
      login: "admin",
      displayName: "Winki Admin",
      passwordHash,
      role: SystemRole.SUPERADMIN,
      emailVerifiedAt: new Date(),
      preferences: {
        create: {
          theme: "system",
          density: "comfortable",
          editorFontSize: 15,
        },
      },
    },
  });

  await prisma.appSetting.upsert({
    where: { key: "archive.retention_days" },
    update: {},
    create: {
      key: "archive.retention_days",
      value: 30,
    },
  });

  await prisma.appSetting.upsert({
    where: { key: "security.policy" },
    update: {},
    create: {
      key: "security.policy",
      value: {
        requireTwoFactorForAdmins: false,
        requireEmailVerification: true,
        maxUploadMb: 100,
        maxExportMb: 500,
      },
    },
  });

  await prisma.space.upsert({
    where: { slug: "getting-started" },
    update: {},
    create: {
      name: "Getting Started",
      slug: "getting-started",
      description: "A starter space for Winki.",
      ownerId: admin.id,
      documents: {
        create: {
          title: "Welcome to Winki",
          slug: "welcome",
          contentMarkdown: "# Welcome to Winki\n\nThis is your first document.",
          createdById: admin.id,
          versions: {
            create: {
              version: 1,
              title: "Welcome to Winki",
              contentMarkdown: "# Welcome to Winki\n\nThis is your first document.",
              authorId: admin.id,
            },
          },
        },
      },
    },
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
