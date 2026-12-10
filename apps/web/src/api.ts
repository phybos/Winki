export type AuthUser = {
  id: string;
  email: string;
  login: string;
  displayName: string;
  role: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
};

export type Space = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
};

export type Folder = {
  id: string;
  name: string;
  slug: string;
  parentFolderId: string | null;
  position: number;
};

export type DocumentListItem = {
  id: string;
  title: string;
  slug: string;
  folderId: string | null;
  updatedAt: string;
};

export type Attachment = {
  id: string;
  filename: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  kind: string;
  documentId: string;
  createdAt: string;
};

export type DocumentDetail = DocumentListItem & {
  contentMarkdown: string;
  description: string | null;
  tags: string[];
  attachments?: Attachment[];
  versions: Array<{ id: string; version: number; source: string; createdAt: string }>;
};

export type DocumentDraft = {
  id: string;
  documentId: string;
  userId: string;
  title: string | null;
  contentMarkdown: string;
  baseVersion: number | null;
  createdAt: string;
  updatedAt: string;
};

export type SearchResult = {
  targetType: "SPACE" | "FOLDER" | "DOCUMENT" | "ATTACHMENT";
  targetId: string;
  title: string;
  excerpt: string;
  tags: string[];
  spaceId: string | null;
  folderId: string | null;
  documentId: string | null;
  updatedAt: string;
};

export type UserPreferences = {
  theme: "system" | "light" | "dark";
  density: "compact" | "comfortable" | "spacious";
  editorFontSize: number;
  toolbarConfig: Record<string, unknown>;
  quickActions: Array<Record<string, unknown>>;
};

export type PreferencesPolicy = {
  allowedThemes: Array<UserPreferences["theme"]>;
  allowedDensities: Array<UserPreferences["density"]>;
  editorFontSizeMin: number;
  editorFontSizeMax: number;
  allowCustomToolbar: boolean;
  allowQuickActions: boolean;
};

export type AdminUser = {
  id: string;
  email: string;
  login: string;
  displayName: string;
  role: "SUPERADMIN" | "ADMIN" | "USER";
  emailVerifiedAt: string | null;
  twoFactorEnabled: boolean;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SecuritySettings = {
  requireTwoFactorForAdmins: boolean;
  requireEmailVerification: boolean;
  maxUploadMb: number;
  maxExportMb: number;
};

export type AuditLog = {
  id: string;
  action: string;
  actorUserId: string | null;
  actorUser?: Pick<AdminUser, "id" | "email" | "login" | "displayName" | "role"> | null;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
};

export type TrashItem = {
  id: string;
  itemType: string;
  itemId: string;
  deletedByUserId: string;
  deletedAt: string;
  purgeAfter: string;
  restoredAt: string | null;
  purgedAt: string | null;
  metadata: unknown;
};

export type PermissionAction =
  | "VIEW"
  | "COMMENT"
  | "CREATE"
  | "EDIT"
  | "DELETE"
  | "PUBLISH"
  | "MANAGE_ACCESS"
  | "MANAGE_STRUCTURE";

export type PermissionEntry = {
  id: string;
  targetType: "SPACE" | "FOLDER" | "DOCUMENT" | "ATTACHMENT";
  targetId: string;
  action: PermissionAction;
  userId: string | null;
  role: "SUPERADMIN" | "ADMIN" | "USER" | null;
  allow: boolean;
  createdAt: string;
};

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { token?: string } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.token) {
    headers.set("authorization", `Bearer ${options.token}`);
  }
  if (options.body && !headers.has("content-type") && !(options.body instanceof FormData)) {
    headers.set("content-type", "application/json");
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) {
    throw new ApiError(data?.error ?? "Request failed", response.status);
  }

  return data as T;
}

export function apiUrl(path: string) {
  return `${API_URL}${path}`;
}

export function realtimeUrl(path: string) {
  const url = new URL(path, API_URL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}
