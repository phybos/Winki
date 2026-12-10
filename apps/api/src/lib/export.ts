import * as archiverModule from "archiver";
import type { Archiver } from "archiver";
import type { Document, Attachment } from "@winki/db";
import { readStoredFile } from "./storage.js";

const ZipArchive = (archiverModule as unknown as {
  ZipArchive: new (options: { zlib: { level: number } }) => Archiver;
}).ZipArchive;

type ExportDocument = Document & {
  attachments: Attachment[];
};

export function documentMarkdown(document: ExportDocument) {
  const frontmatter = [
    "---",
    `title: ${quoteFrontmatter(document.title)}`,
    `slug: ${quoteFrontmatter(document.slug)}`,
    document.description ? `description: ${quoteFrontmatter(document.description)}` : null,
    document.tags.length > 0 ? `tags: [${document.tags.map(quoteFrontmatter).join(", ")}]` : null,
    `created_at: ${document.createdAt.toISOString()}`,
    `updated_at: ${document.updatedAt.toISOString()}`,
    "---",
  ].filter(Boolean);

  const attachmentSection =
    document.attachments.length > 0
      ? [
          "",
          "## Attachments",
          "",
          ...document.attachments.map((attachment) => {
            const relativePath = `attachments/${safeFilename(attachment.filename)}`;
            return `- [${attachment.filename}](${relativePath})`;
          }),
        ]
      : [];

  return [...frontmatter, "", document.contentMarkdown, ...attachmentSection, ""].join("\n");
}

export function documentText(document: ExportDocument) {
  const parts = [
    document.title,
    "=".repeat(document.title.length),
    "",
    document.description ?? "",
    "",
    stripMarkdown(document.contentMarkdown),
  ];

  if (document.attachments.length > 0) {
    parts.push(
      "",
      "Attachments",
      "-----------",
      ...document.attachments.map((attachment) => `${attachment.filename} (${attachment.extension || "file"})`),
    );
  }

  return `${parts.filter((part, index) => index < 3 || part !== "").join("\n")}\n`;
}

export function documentPdf(document: ExportDocument) {
  const lines = wrapText(documentText(document), 88);
  const pages = chunk(lines, 42);
  const objects: string[] = [];
  const pageObjectIds: number[] = [];

  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push("");

  for (const pageLines of pages.length > 0 ? pages : [[""]]) {
    const contentObjectId = objects.length + 1;

    const stream = [
      "BT",
      "/F1 11 Tf",
      "50 780 Td",
      "14 TL",
      ...pageLines.map((line, index) => `${index === 0 ? "" : "T* "}${pdfText(line)} Tj`),
      "ET",
    ].join("\n");

    objects.push(`<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`);
    const pageObjectId = objects.length + 1;
    pageObjectIds.push(pageObjectId);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 __FONT_OBJECT_ID__ 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
    );
  }

  objects[1] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjectIds.length} >>`;
  const fontObjectId = objects.length + 1;
  for (const [index, object] of objects.entries()) {
    objects[index] = object.replace("__FONT_OBJECT_ID__", fontObjectId.toString());
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  return buildPdf(objects);
}

export function createZipArchive() {
  return new ZipArchive({
    zlib: { level: 9 },
  });
}

export function createDocxArchive(document: ExportDocument) {
  const archive = createZipArchive();
  const paragraphs = [
    document.title,
    document.description,
    ...stripMarkdown(document.contentMarkdown).split(/\n+/),
    document.attachments.length > 0 ? "Attachments" : null,
    ...document.attachments.map((attachment) => `${attachment.filename} (${attachment.extension || "file"})`),
  ].filter((line): line is string => Boolean(line && line.trim()));

  archive.append(contentTypesXml(), { name: "[Content_Types].xml" });
  archive.append(rootRelationshipsXml(), { name: "_rels/.rels" });
  archive.append(documentXml(paragraphs), { name: "word/document.xml" });

  return archive;
}

export function appendDocumentToArchive(input: {
  archive: Archiver;
  document: ExportDocument;
  basePath?: string;
}) {
  const documentDir = joinZipPath(input.basePath, safeFilename(input.document.title));
  input.archive.append(documentMarkdown(input.document), {
    name: joinZipPath(documentDir, "document.md"),
  });
  input.archive.append(documentText(input.document), {
    name: joinZipPath(documentDir, "document.txt"),
  });

  for (const attachment of input.document.attachments) {
    const stream = readStoredFile(attachment.storageKey);

    if (stream) {
      input.archive.append(stream, {
        name: joinZipPath(documentDir, "attachments", safeFilename(attachment.filename)),
      });
    }
  }
}

export function safeFilename(value: string) {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/\.+$/g, "")
    .slice(0, 120);

  return normalized || "untitled";
}

function joinZipPath(...parts: Array<string | undefined>) {
  return parts.filter(Boolean).join("/").replace(/\/+/g, "/");
}

function quoteFrontmatter(value: string) {
  return JSON.stringify(value);
}

function stripMarkdown(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>#-]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildPdf(objects: string[]) {
  const header = "%PDF-1.4\n";
  const offsets: number[] = [];
  let body = "";

  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(header + body, "utf8"));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(header + body, "utf8");
  const xref = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.map((offset) => `${offset.toString().padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    xrefOffset.toString(),
    "%%EOF",
    "",
  ].join("\n");

  return Buffer.from(header + body + xref, "utf8");
}

function pdfText(value: string) {
  return `(${value.replace(/[\\()]/g, "\\$&").replace(/[^\x20-\x7E]/g, "?")})`;
}

function wrapText(text: string, width: number) {
  const lines: string[] = [];

  for (const sourceLine of text.split(/\r?\n/)) {
    const words = sourceLine.split(/\s+/).filter(Boolean);
    let current = "";

    for (const word of words) {
      if (`${current} ${word}`.trim().length > width) {
        if (current) {
          lines.push(current);
        }
        current = word;
      } else {
        current = `${current} ${word}`.trim();
      }
    }

    lines.push(current);
  }

  return lines;
}

function chunk<T>(items: T[], size: number) {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

function contentTypesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
}

function rootRelationshipsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
}

function documentXml(paragraphs: string[]) {
  const body = paragraphs
    .map((paragraph) => `<w:p><w:r><w:t xml:space="preserve">${xmlText(paragraph)}</w:t></w:r></w:p>`)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;
}

function xmlText(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
