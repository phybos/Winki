import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { FastifyInstance } from "fastify";
import { canPerform } from "./permissions.js";
import { prisma } from "./prisma.js";
import { upsertSearchIndex } from "./search.js";
import { verifyAccessToken } from "./tokens.js";
import { writeAuditLog } from "./audit.js";

type RealtimeStatus = "online" | "typing" | "editing";

type RealtimeClient = {
  id: string;
  documentId: string;
  user: {
    id: string;
    email: string;
    login: string;
    role: string;
  };
  socket: Socket;
  status: RealtimeStatus;
  cursor?: unknown;
  color: string;
};

type ClientMessage =
  | {
      type: "presence";
      status?: RealtimeStatus;
      cursor?: unknown;
      color?: string;
    }
  | {
      type: "sync";
      title?: string;
      contentMarkdown: string;
    }
  | {
      type: "save";
      title?: string;
      contentMarkdown: string;
      baseVersion?: number;
    };

const clientsByDocument = new Map<string, Set<RealtimeClient>>();
let clientCounter = 0;

export function registerRealtime(app: FastifyInstance) {
  app.server.on("upgrade", async (request, socket) => {
    if (!request.url?.startsWith("/realtime/documents/")) {
      socket.destroy();
      return;
    }

    try {
      const netSocket = socket as Socket;
      const client = await authenticateClient(request, netSocket);
      acceptWebSocket(request, netSocket);
      addClient(client);

      send(client, {
        type: "ready",
        clientId: client.id,
        documentId: client.documentId,
        participants: participants(client.documentId),
      });
      broadcast(client.documentId, {
        type: "participants",
        participants: participants(client.documentId),
      });

      socket.on("data", (data) => {
        for (const payload of decodeFrames(data)) {
          void handleClientMessage(client, payload);
        }
      });
      socket.on("close", () => removeClient(client));
      socket.on("error", () => removeClient(client));
    } catch (error) {
      app.log.warn({ error }, "Realtime websocket rejected");
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    }
  });
}

export function realtimeStats() {
  return {
    documents: clientsByDocument.size,
    clients: [...clientsByDocument.values()].reduce((count, clients) => count + clients.size, 0),
    documentIds: [...clientsByDocument.keys()],
  };
}

export function realtimeParticipants(documentId: string) {
  return participants(documentId);
}

async function authenticateClient(request: IncomingMessage, socket: Socket): Promise<RealtimeClient> {
  const url = new URL(request.url ?? "", "http://localhost");
  const documentId = url.pathname.replace("/realtime/documents/", "").split("/")[0];
  const token = url.searchParams.get("token");

  if (!documentId || !token) {
    throw new Error("Missing document id or token");
  }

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
    throw new Error("Invalid session");
  }

  const actor = {
    id: session.user.id,
    email: session.user.email,
    login: session.user.login,
    role: session.user.role,
  };
  const allowed = await canPerform(actor, "VIEW", { type: "DOCUMENT", id: documentId });

  if (!allowed) {
    throw new Error("Access denied");
  }

  return {
    id: `rt-${Date.now().toString(36)}-${++clientCounter}`,
    documentId,
    user: actor,
    socket,
    status: "online",
    color: colorForUser(actor.id),
  };
}

async function handleClientMessage(client: RealtimeClient, payload: string) {
  const message = JSON.parse(payload) as ClientMessage;

  if (message.type === "presence") {
    client.status = message.status ?? client.status;
    client.cursor = message.cursor;
    client.color = message.color ?? client.color;

    broadcast(client.documentId, {
      type: "participants",
      participants: participants(client.documentId),
    });
    return;
  }

  if (message.type === "sync") {
    broadcast(
      client.documentId,
      {
        type: "document.updated",
        authorClientId: client.id,
        title: message.title,
        contentMarkdown: message.contentMarkdown,
      },
      client,
    );
    return;
  }

  if (message.type === "save") {
    const allowed = await canPerform(client.user, "EDIT", { type: "DOCUMENT", id: client.documentId });

    if (!allowed) {
      send(client, { type: "error", error: "Access denied" });
      return;
    }

    const current = await prisma.document.findFirst({
      where: { id: client.documentId, deletedAt: null },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });

    if (!current) {
      send(client, { type: "error", error: "Document not found" });
      return;
    }

    const nextVersion = (current.versions[0]?.version ?? 0) + 1;
    const document = await prisma.document.update({
      where: { id: current.id },
      data: {
        title: message.title ?? current.title,
        contentMarkdown: message.contentMarkdown,
        versions: {
          create: {
            version: nextVersion,
            title: message.title ?? current.title,
            contentMarkdown: message.contentMarkdown,
            source: "realtime",
            authorId: client.user.id,
          },
        },
      },
    });

    await upsertSearchIndex({
      targetType: "DOCUMENT",
      targetId: document.id,
      title: document.title,
      body: `${document.description ?? ""}\n${document.contentMarkdown}`,
      tags: document.tags,
      spaceId: document.spaceId,
      folderId: document.folderId,
      documentId: document.id,
      ownerUserId: document.createdById,
      targetCreatedAt: document.createdAt,
      targetUpdatedAt: document.updatedAt,
      deletedAt: document.deletedAt,
    });

    await writeAuditLog({
      actorUserId: client.user.id,
      action: "document.realtime_saved",
      targetType: "DOCUMENT",
      targetId: document.id,
      metadata: { version: nextVersion, baseVersion: message.baseVersion },
    });

    broadcast(client.documentId, {
      type: "document.saved",
      authorClientId: client.id,
      document,
      version: nextVersion,
    });
  }
}

function acceptWebSocket(request: IncomingMessage, socket: Socket) {
  const key = request.headers["sec-websocket-key"];

  if (typeof key !== "string") {
    throw new Error("Missing websocket key");
  }

  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");

  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );
}

function addClient(client: RealtimeClient) {
  const clients = clientsByDocument.get(client.documentId) ?? new Set<RealtimeClient>();
  clients.add(client);
  clientsByDocument.set(client.documentId, clients);
}

function removeClient(client: RealtimeClient) {
  const clients = clientsByDocument.get(client.documentId);
  clients?.delete(client);

  if (clients?.size === 0) {
    clientsByDocument.delete(client.documentId);
  }

  broadcast(client.documentId, {
    type: "participants",
    participants: participants(client.documentId),
  });
}

function participants(documentId: string) {
  return [...(clientsByDocument.get(documentId) ?? [])].map((client) => ({
    clientId: client.id,
    user: client.user,
    status: client.status,
    cursor: client.cursor,
    color: client.color,
  }));
}

function broadcast(documentId: string, payload: unknown, except?: RealtimeClient) {
  for (const client of clientsByDocument.get(documentId) ?? []) {
    if (client !== except) {
      send(client, payload);
    }
  }
}

function send(client: RealtimeClient, payload: unknown) {
  if (!client.socket.writable) {
    return;
  }

  client.socket.write(encodeTextFrame(JSON.stringify(payload)));
}

function encodeTextFrame(payload: string) {
  const body = Buffer.from(payload, "utf8");
  const headerLength = body.length < 126 ? 2 : body.length <= 0xffff ? 4 : 10;
  const frame = Buffer.alloc(headerLength + body.length);

  frame[0] = 0x81;

  if (body.length < 126) {
    frame[1] = body.length;
  } else if (body.length <= 0xffff) {
    frame[1] = 126;
    frame.writeUInt16BE(body.length, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(body.length), 2);
  }

  body.copy(frame, headerLength);
  return frame;
}

function decodeFrames(buffer: Buffer) {
  const messages: string[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset]! & 0x0f;
    const secondByte = buffer[offset + 1]!;
    const masked = Boolean(secondByte & 0x80);
    let length = secondByte & 0x7f;
    offset += 2;

    if (length === 126) {
      length = buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      length = Number(buffer.readBigUInt64BE(offset));
      offset += 8;
    }

    const mask = masked ? buffer.subarray(offset, offset + 4) : null;
    offset += masked ? 4 : 0;

    const payload = buffer.subarray(offset, offset + length);
    offset += length;

    if (opcode === 0x8) {
      break;
    }

    if (opcode !== 0x1) {
      continue;
    }

    if (mask) {
      const unmasked = Buffer.alloc(payload.length);
      for (let index = 0; index < payload.length; index += 1) {
        unmasked[index] = payload[index]! ^ mask[index % 4]!;
      }
      messages.push(unmasked.toString("utf8"));
    } else {
      messages.push(payload.toString("utf8"));
    }
  }

  return messages;
}

function colorForUser(userId: string) {
  const palette = ["#2563eb", "#059669", "#dc2626", "#9333ea", "#d97706", "#0891b2"];
  const hash = [...userId].reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return palette[hash % palette.length] ?? palette[0]!;
}
