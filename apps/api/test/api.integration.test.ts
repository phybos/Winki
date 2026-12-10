import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { buildApp } from "../src/app.js";

const prisma = new PrismaClient();
const app = await buildApp();

let accessToken = "";
let appListening = false;
const createdIds = {
  userId: "",
  spaceId: "",
  documentId: "",
  shareId: "",
  attachmentId: "",
};

before(async () => {
  const login = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: {
      identifier: "admin",
      password: "ChangeMe123!",
    },
  });

  assert.equal(login.statusCode, 200);
  const loginBody = JSON.parse(login.body);
  accessToken = loginBody.accessToken;
  createdIds.userId = loginBody.user.id;
});

after(async () => {
  await prisma.appSetting.deleteMany({
    where: { key: "preferences.policy" },
  });
  await prisma.userPreferences.deleteMany({
    where: { userId: createdIds.userId || "__missing__" },
  });
  await prisma.shareLink.deleteMany({
    where: {
      OR: [
        { id: createdIds.shareId || "__missing__" },
        { targetId: createdIds.documentId || "__missing__" },
        { targetId: createdIds.spaceId || "__missing__" },
      ],
    },
  });
  await prisma.searchIndex.deleteMany({
    where: {
      OR: [
        { targetId: createdIds.documentId || "__missing__" },
        { targetId: createdIds.spaceId || "__missing__" },
        { spaceId: createdIds.spaceId || "__missing__" },
      ],
    },
  });
  await prisma.trashItem.deleteMany({
    where: {
      OR: [
        { itemId: createdIds.documentId || "__missing__" },
        { itemId: createdIds.spaceId || "__missing__" },
        { itemId: createdIds.attachmentId || "__missing__" },
      ],
    },
  });
  await prisma.space.deleteMany({
    where: { id: createdIds.spaceId || "__missing__" },
  });
  await app.close();
  await prisma.$disconnect();
});

function authHeaders() {
  return {
    authorization: `Bearer ${accessToken}`,
  };
}

describe("Winki API integration", () => {
  test("health endpoint responds", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health",
    });

    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).ok, true);
  });

  test("creates a space and document", async () => {
    const suffix = Date.now().toString(36);
    const space = await app.inject({
      method: "POST",
      url: "/spaces",
      headers: authHeaders(),
      payload: {
        name: `Integration Space ${suffix}`,
        slug: `integration-space-${suffix}`,
        description: "Created by integration tests.",
      },
    });

    assert.equal(space.statusCode, 201);
    createdIds.spaceId = JSON.parse(space.body).space.id;

    const document = await app.inject({
      method: "POST",
      url: `/spaces/${createdIds.spaceId}/documents`,
      headers: authHeaders(),
      payload: {
        title: `Integration Document ${suffix}`,
        slug: `integration-document-${suffix}`,
        contentMarkdown: "# Integration\n\nSearchable body for integration tests.",
        tags: ["integration"],
      },
    });

    assert.equal(document.statusCode, 201);
    createdIds.documentId = JSON.parse(document.body).document.id;
  });

  test("updates structure metadata and moves document", async () => {
    const suffix = Date.now().toString(36);
    const updateSpace = await app.inject({
      method: "PATCH",
      url: `/spaces/${createdIds.spaceId}`,
      headers: authHeaders(),
      payload: {
        description: "Updated by structure integration test.",
      },
    });
    const parentFolder = await app.inject({
      method: "POST",
      url: `/spaces/${createdIds.spaceId}/folders`,
      headers: authHeaders(),
      payload: {
        name: `Parent Folder ${suffix}`,
        slug: `parent-folder-${suffix}`,
      },
    });
    const parentFolderId = JSON.parse(parentFolder.body).folder.id;
    const childFolder = await app.inject({
      method: "POST",
      url: `/spaces/${createdIds.spaceId}/folders`,
      headers: authHeaders(),
      payload: {
        name: `Child Folder ${suffix}`,
        slug: `child-folder-${suffix}`,
        parentFolderId,
        position: 10,
      },
    });
    const childFolderId = JSON.parse(childFolder.body).folder.id;
    const updateFolder = await app.inject({
      method: "PATCH",
      url: `/folders/${childFolderId}`,
      headers: authHeaders(),
      payload: {
        name: `Moved Folder ${suffix}`,
        slug: `moved-folder-${suffix}`,
        parentFolderId: null,
        position: 1,
      },
    });
    const moveDocument = await app.inject({
      method: "PATCH",
      url: `/documents/${createdIds.documentId}`,
      headers: authHeaders(),
      payload: {
        folderId: childFolderId,
        slug: `moved-document-${suffix}`,
      },
    });
    const tree = await app.inject({
      method: "GET",
      url: `/spaces/${createdIds.spaceId}/tree`,
      headers: authHeaders(),
    });
    const documentIndex = await prisma.searchIndex.findUniqueOrThrow({
      where: {
        targetType_targetId: {
          targetType: "DOCUMENT",
          targetId: createdIds.documentId,
        },
      },
    });

    assert.equal(updateSpace.statusCode, 200);
    assert.equal(parentFolder.statusCode, 201);
    assert.equal(childFolder.statusCode, 201);
    assert.equal(updateFolder.statusCode, 200);
    assert.equal(JSON.parse(updateFolder.body).folder.parentFolderId, null);
    assert.equal(moveDocument.statusCode, 200);
    assert.equal(JSON.parse(moveDocument.body).document.folderId, childFolderId);
    assert.equal(tree.statusCode, 200);
    assert.ok(JSON.parse(tree.body).folders.some((folder: { id: string }) => folder.id === childFolderId));
    assert.equal(documentIndex.folderId, childFolderId);
  });

  test("exports document as markdown, pdf, docx and zip", async () => {
    const markdown = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/export?format=md`,
      headers: authHeaders(),
    });
    const pdf = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/export?format=pdf`,
      headers: authHeaders(),
    });
    const docx = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/export?format=docx`,
      headers: authHeaders(),
    });
    const zip = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/export?format=zip`,
      headers: authHeaders(),
    });

    assert.equal(markdown.statusCode, 200);
    assert.match(markdown.body, /Integration Document/);
    assert.equal(pdf.statusCode, 200);
    assert.equal(pdf.rawPayload.subarray(0, 4).toString(), "%PDF");
    assert.equal(docx.statusCode, 200);
    assert.equal(docx.rawPayload.subarray(0, 2).toString(), "PK");
    assert.equal(zip.statusCode, 200);
    assert.ok(zip.rawPayload.length > 100);
  });

  test("archives and restores an attachment with search index", async () => {
    const attachment = await prisma.attachment.create({
      data: {
        filename: "integration-note.txt",
        extension: "txt",
        mimeType: "text/plain",
        sizeBytes: 12,
        storageKey: `integration/${Date.now()}/integration-note.txt`,
        kind: "FILE",
        spaceId: createdIds.spaceId,
        documentId: createdIds.documentId,
        uploadedById: createdIds.userId,
      },
    });
    createdIds.attachmentId = attachment.id;

    await prisma.searchIndex.create({
      data: {
        targetType: "ATTACHMENT",
        targetId: attachment.id,
        title: attachment.filename,
        body: `${attachment.extension} ${attachment.mimeType}`,
        spaceId: attachment.spaceId,
        documentId: attachment.documentId,
        ownerUserId: attachment.uploadedById,
        targetCreatedAt: attachment.createdAt,
        targetUpdatedAt: attachment.createdAt,
      },
    });

    const remove = await app.inject({
      method: "DELETE",
      url: `/attachments/${attachment.id}`,
      headers: authHeaders(),
    });
    const trashItem = JSON.parse(remove.body).trashItem;
    const restore = await app.inject({
      method: "POST",
      url: `/admin/trash/${trashItem.id}/restore`,
      headers: authHeaders(),
    });
    const restoredAttachment = await prisma.attachment.findUniqueOrThrow({
      where: { id: attachment.id },
    });
    const restoredIndex = await prisma.searchIndex.findUniqueOrThrow({
      where: {
        targetType_targetId: {
          targetType: "ATTACHMENT",
          targetId: attachment.id,
        },
      },
    });

    assert.equal(remove.statusCode, 200);
    assert.equal(restore.statusCode, 200);
    assert.equal(restoredAttachment.deletedAt, null);
    assert.equal(restoredIndex.deletedAt, null);
  });

  test("autosaves and publishes a document draft", async () => {
    const autosave = await app.inject({
      method: "PUT",
      url: `/documents/${createdIds.documentId}/draft`,
      headers: authHeaders(),
      payload: {
        title: "Integration Draft Title",
        contentMarkdown: "# Integration Draft\n\nSearchable body for integration tests after draft publish.",
        baseVersion: 1,
      },
    });
    const draft = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/draft`,
      headers: authHeaders(),
    });
    const publish = await app.inject({
      method: "POST",
      url: `/documents/${createdIds.documentId}/draft/publish`,
      headers: authHeaders(),
    });
    const draftAfterPublish = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/draft`,
      headers: authHeaders(),
    });
    const secondAutosave = await app.inject({
      method: "PUT",
      url: `/documents/${createdIds.documentId}/draft`,
      headers: authHeaders(),
      payload: {
        title: "Discarded Draft Title",
        contentMarkdown: "# Discarded draft",
        baseVersion: 2,
      },
    });
    const discard = await app.inject({
      method: "DELETE",
      url: `/documents/${createdIds.documentId}/draft`,
      headers: authHeaders(),
    });
    const draftAfterDiscard = await app.inject({
      method: "GET",
      url: `/documents/${createdIds.documentId}/draft`,
      headers: authHeaders(),
    });

    assert.equal(autosave.statusCode, 200);
    assert.equal(JSON.parse(draft.body).draft.title, "Integration Draft Title");
    assert.equal(publish.statusCode, 200);
    assert.equal(JSON.parse(publish.body).document.title, "Integration Draft Title");
    assert.equal(JSON.parse(draftAfterPublish.body).draft, null);
    assert.equal(secondAutosave.statusCode, 200);
    assert.equal(discard.statusCode, 200);
    assert.equal(JSON.parse(draftAfterDiscard.body).draft, null);
  });

  test("saves a realtime document session over websocket", async () => {
    if (!createdIds.documentId) {
      await createIntegrationSpaceAndDocument();
    }

    const client = await connectRealtimeClient(createdIds.documentId);

    try {
      const ready = await client.waitFor("ready");

      client.send({
        type: "presence",
        status: "editing",
        cursor: { line: 3, column: 1 },
      });
      await client.waitForMatch(
        "participants",
        (message) =>
          Array.isArray(message.participants) &&
          message.participants.some(
            (participant) => isRecord(participant) && participant.status === "editing",
          ),
      );
      const presence = await app.inject({
        method: "GET",
        url: `/documents/${createdIds.documentId}/realtime/presence`,
        headers: authHeaders(),
      });
      const realtime = await app.inject({
        method: "GET",
        url: "/admin/realtime",
        headers: authHeaders(),
      });

      client.send({
        type: "save",
        title: "Realtime Integration Title",
        contentMarkdown: "# Realtime\n\nSearchable body saved from websocket.",
        baseVersion: 2,
      });

      const saved = await client.waitFor("document.saved");

      const version = await prisma.documentVersion.findFirstOrThrow({
        where: {
          documentId: createdIds.documentId,
          source: "realtime",
        },
        orderBy: { version: "desc" },
      });

      assert.equal(ready.documentId, createdIds.documentId);
      assert.equal(presence.statusCode, 200);
      assert.ok(
        JSON.parse(presence.body).participants.some(
          (participant: { status: string }) => participant.status === "editing",
        ),
      );
      assert.equal(realtime.statusCode, 200);
      assert.equal(JSON.parse(realtime.body).realtime.clients, 1);
      assert.equal(saved.version, version.version);
      assert.equal(version.title, "Realtime Integration Title");
    } finally {
      client.close();
    }
  });

  test("updates user preferences within admin policy", async () => {
    const policy = await app.inject({
      method: "PUT",
      url: "/admin/settings/preferences",
      headers: authHeaders(),
      payload: {
        allowedThemes: ["system", "dark"],
        allowedDensities: ["comfortable", "compact"],
        editorFontSizeMin: 14,
        editorFontSizeMax: 18,
        allowCustomToolbar: true,
        allowQuickActions: true,
      },
    });
    const update = await app.inject({
      method: "PUT",
      url: "/me/preferences",
      headers: authHeaders(),
      payload: {
        theme: "dark",
        density: "compact",
        editorFontSize: 16,
        toolbarConfig: { buttons: ["bold", "italic"] },
        quickActions: [{ id: "new-doc", label: "New document" }],
      },
    });
    const disallowed = await app.inject({
      method: "PUT",
      url: "/me/preferences",
      headers: authHeaders(),
      payload: {
        theme: "light",
      },
    });
    const read = await app.inject({
      method: "GET",
      url: "/me/preferences",
      headers: authHeaders(),
    });

    assert.equal(policy.statusCode, 200);
    assert.equal(update.statusCode, 200);
    assert.equal(JSON.parse(update.body).preferences.theme, "dark");
    assert.equal(disallowed.statusCode, 400);
    assert.equal(read.statusCode, 200);
    assert.deepEqual(JSON.parse(read.body).policy.allowedThemes, ["system", "dark"]);
  });

  test("lists audit logs for security review", async () => {
    const logs = await app.inject({
      method: "GET",
      url: "/admin/audit-logs?action=auth.login&limit=5",
      headers: authHeaders(),
    });

    assert.equal(logs.statusCode, 200);
    const body = JSON.parse(logs.body);
    assert.ok(body.logs.length >= 1);
    assert.equal(body.logs[0].action, "auth.login");
    assert.ok("nextCursor" in body);
  });

  test("indexes and searches document", async () => {
    const reindex = await app.inject({
      method: "POST",
      url: "/admin/search/reindex",
      headers: authHeaders(),
    });
    const search = await app.inject({
      method: "GET",
      url: "/search?q=Searchable",
      headers: authHeaders(),
    });

    assert.equal(reindex.statusCode, 200);
    assert.equal(search.statusCode, 200);
    const results = JSON.parse(search.body).results;
    assert.ok(results.some((result: { targetId: string }) => result.targetId === createdIds.documentId));
  });

  test("creates and revokes a limited share link", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/shares",
      headers: authHeaders(),
      payload: {
        targetType: "DOCUMENT",
        targetId: createdIds.documentId,
        fragmentType: "heading",
        fragmentValue: "Integration",
        maxUses: 1,
      },
    });

    assert.equal(create.statusCode, 201);
    const created = JSON.parse(create.body);
    createdIds.shareId = created.share.id;

    const firstOpen = await app.inject({
      method: "GET",
      url: `/share/${created.token}`,
    });
    const secondOpen = await app.inject({
      method: "GET",
      url: `/share/${created.token}`,
    });
    const revoke = await app.inject({
      method: "DELETE",
      url: `/shares/${created.share.id}`,
      headers: authHeaders(),
    });

    assert.equal(firstOpen.statusCode, 200);
    assert.equal(secondOpen.statusCode, 410);
    assert.equal(revoke.statusCode, 200);
  });
});

async function createIntegrationSpaceAndDocument() {
  const suffix = Date.now().toString(36);
  const space = await app.inject({
    method: "POST",
    url: "/spaces",
    headers: authHeaders(),
    payload: {
      name: `Integration Space ${suffix}`,
      slug: `integration-space-${suffix}`,
      description: "Created by integration tests.",
    },
  });

  assert.equal(space.statusCode, 201);
  createdIds.spaceId = JSON.parse(space.body).space.id;

  const document = await app.inject({
    method: "POST",
    url: `/spaces/${createdIds.spaceId}/documents`,
    headers: authHeaders(),
    payload: {
      title: `Integration Document ${suffix}`,
      slug: `integration-document-${suffix}`,
      contentMarkdown: "# Integration\n\nSearchable body for integration tests.",
      tags: ["integration"],
    },
  });

  assert.equal(document.statusCode, 201);
  createdIds.documentId = JSON.parse(document.body).document.id;
}

async function connectRealtimeClient(documentId: string) {
  await ensureListening();

  const address = app.server.address() as AddressInfo;
  const socket = net.createConnection(address.port, "127.0.0.1");
  const messages: unknown[] = [];
  const waiters = new Map<string, Array<(message: Record<string, unknown>) => void>>();
  const key = randomBytes(16).toString("base64");
  let handshaken = false;
  let buffer = Buffer.alloc(0);
  let settleHandshake: ((value: void | PromiseLike<void>) => void) | null = null;
  let rejectHandshake: ((reason?: unknown) => void) | null = null;
  const handshake = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for websocket handshake")), 5000);
    settleHandshake = () => {
      clearTimeout(timeout);
      resolve();
    };
    rejectHandshake = (reason?: unknown) => {
      clearTimeout(timeout);
      reject(reason);
    };
  });

  socket.on("error", (error) => rejectHandshake?.(error));

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);

    if (!handshaken) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        return;
      }

      const headers = buffer.subarray(0, headerEnd).toString("utf8");
      if (!headers.includes("101 Switching Protocols")) {
        rejectHandshake?.(new Error(headers.split(/\r?\n/)[0] ?? "Websocket handshake failed"));
        socket.destroy();
        return;
      }

      handshaken = true;
      settleHandshake?.();
      buffer = buffer.subarray(headerEnd + 4);
    }

    for (const message of decodeServerFrames(buffer)) {
      messages.push(message);
      if (isRecord(message) && typeof message.type === "string") {
        for (const resolve of waiters.get(message.type) ?? []) {
          resolve(message);
        }
        waiters.delete(message.type);
      }
    }
    buffer = Buffer.alloc(0);
  });

  await new Promise<void>((resolve) => socket.once("connect", resolve));

  socket.write(
    [
      `GET /realtime/documents/${documentId}?token=${encodeURIComponent(accessToken)} HTTP/1.1`,
      "Host: 127.0.0.1",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${key}`,
      "Sec-WebSocket-Version: 13",
      "",
      "",
    ].join("\r\n"),
  );

  await handshake;

  return {
    send(payload: unknown) {
      socket.write(encodeClientFrame(JSON.stringify(payload)));
    },
    waitFor(type: string) {
      const existing = messages.find((message) => isRecord(message) && message.type === type);
      if (isRecord(existing)) {
        return Promise.resolve(existing);
      }

      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 5000);
        const wrappedResolve = (message: Record<string, unknown>) => {
          clearTimeout(timeout);
          resolve(message);
        };
        waiters.set(type, [...(waiters.get(type) ?? []), wrappedResolve]);
      });
    },
    waitForMatch(type: string, predicate: (message: Record<string, unknown>) => boolean) {
      const existing = messages.find(
        (message) => isRecord(message) && message.type === type && predicate(message),
      );
      if (isRecord(existing)) {
        return Promise.resolve(existing);
      }

      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 5000);
        const wrappedResolve = (message: Record<string, unknown>) => {
          if (predicate(message)) {
            clearTimeout(timeout);
            resolve(message);
          } else {
            waiters.set(type, [...(waiters.get(type) ?? []), wrappedResolve]);
          }
        };
        waiters.set(type, [...(waiters.get(type) ?? []), wrappedResolve]);
      });
    },
    close() {
      socket.destroy();
    },
  };
}

async function ensureListening() {
  if (appListening) {
    return;
  }

  await app.listen({ port: 0, host: "127.0.0.1" });
  appListening = true;
}

function encodeClientFrame(payload: string) {
  const body = Buffer.from(payload, "utf8");
  const mask = randomBytes(4);
  const header = Buffer.alloc(body.length < 126 ? 2 : 4);

  header[0] = 0x81;

  if (body.length < 126) {
    header[1] = 0x80 | body.length;
  } else {
    header[1] = 0x80 | 126;
    header.writeUInt16BE(body.length, 2);
  }

  const masked = Buffer.alloc(body.length);
  for (let index = 0; index < body.length; index += 1) {
    masked[index] = body[index]! ^ mask[index % 4]!;
  }

  return Buffer.concat([header, mask, masked]);
}

function decodeServerFrames(buffer: Buffer) {
  const messages: unknown[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset]! & 0x0f;
    let length = buffer[offset + 1]! & 0x7f;
    offset += 2;

    if (length === 126) {
      length = buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      length = Number(buffer.readBigUInt64BE(offset));
      offset += 8;
    }

    if (offset + length > buffer.length) {
      break;
    }

    const payload = buffer.subarray(offset, offset + length).toString("utf8");
    offset += length;

    if (opcode === 0x1) {
      messages.push(JSON.parse(payload));
    }
  }

  return messages;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
