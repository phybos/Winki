import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import type { MultipartFile } from "@fastify/multipart";
import { config } from "../config.js";

export function attachmentKind(mimeType: string) {
  if (mimeType.startsWith("image/")) {
    return "IMAGE" as const;
  }

  if (mimeType.startsWith("video/")) {
    return "VIDEO" as const;
  }

  return "FILE" as const;
}

export async function saveUpload(input: {
  file: MultipartFile;
  spaceId: string;
  documentId: string;
}) {
  const extension = extname(input.file.filename).replace(/^\./, "").toLowerCase();
  const safeExtension = extension ? `.${extension}` : "";
  const storageKey = join(input.spaceId, input.documentId, `${randomUUID()}${safeExtension}`);
  const destination = storagePath(storageKey);
  const destinationDir = dirname(destination);

  assertInsideUploadDir(destination);
  await mkdir(destinationDir, { recursive: true });
  await pipeline(input.file.file, createWriteStream(destination));

  const saved = await stat(destination);

  return {
    storageKey: normalize(storageKey).replace(/\\/g, "/"),
    sizeBytes: saved.size,
    extension,
    mimeType: input.file.mimetype || "application/octet-stream",
    filename: input.file.filename,
    kind: attachmentKind(input.file.mimetype || "application/octet-stream"),
  };
}

export function readStoredFile(storageKey: string) {
  const path = storagePath(storageKey);
  assertInsideUploadDir(path);

  if (!existsSync(path)) {
    return null;
  }

  return createReadStream(path);
}

export function storagePath(storageKey: string) {
  return resolve(config.UPLOAD_DIR, storageKey);
}

function assertInsideUploadDir(path: string) {
  const root = resolve(config.UPLOAD_DIR);
  const target = resolve(path);

  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error("Invalid storage path");
  }
}
