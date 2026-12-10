import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  EllipsisVertical,
  ExternalLink,
  FileCog,
  FilePlus,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  History,
  Info,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Shield,
  Sun,
  Trash2,
  Upload,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  apiRequest,
  apiUrl,
  realtimeUrl,
  type AdminUser,
  type Attachment,
  type AuditLog,
  type AuthUser,
  type DocumentDetail,
  type DocumentDraft,
  type DocumentListItem,
  type Folder,
  type PermissionAction,
  type PermissionEntry,
  type PreferencesPolicy,
  type SearchResult,
  type SecuritySettings,
  type Space,
  type TrashItem,
  type UserPreferences,
} from "./api";
import { cn } from "./lib/utils";

type Session = {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
};

type SpaceTree = {
  space: Space;
  folders: Folder[];
  documents: DocumentListItem[];
};

type ExportFormat = "md" | "txt" | "pdf" | "docx" | "zip" | "html";
type CreateDialogState = { type: "folder" | "document"; parentFolderId: string | null } | null;
type DeleteDialogState =
  | { type: "document"; document: DocumentDetail }
  | { type: "folder"; folder: Folder }
  | { type: "attachment"; attachment: Attachment }
  | null;
type RollbackDialogState = { version: number } | null;
type FilePropertiesState = "properties" | "settings" | "versions" | null;
type RealtimeStatus = "online" | "typing" | "editing";
type RealtimeParticipant = {
  clientId: string;
  user: Pick<AuthUser, "id" | "email" | "login" | "role">;
  status: RealtimeStatus;
  color: string;
};
type RealtimeMessage =
  | { type: "ready"; clientId: string; participants: RealtimeParticipant[] }
  | { type: "participants"; participants: RealtimeParticipant[] }
  | { type: "document.updated"; authorClientId: string; title?: string; contentMarkdown: string }
  | { type: "document.saved"; authorClientId: string; document: DocumentDetail; version: number }
  | { type: "error"; error: string };

const permissionActions: PermissionAction[] = [
  "VIEW",
  "COMMENT",
  "CREATE",
  "EDIT",
  "DELETE",
  "PUBLISH",
  "MANAGE_ACCESS",
  "MANAGE_STRUCTURE",
];
const permissionRoles: NonNullable<PermissionEntry["role"]>[] = ["SUPERADMIN", "ADMIN", "USER"];

const defaultPreferences: UserPreferences = {
  theme: "dark",
  density: "comfortable",
  editorFontSize: 15,
  toolbarConfig: {},
  quickActions: [],
};

const storedSession = localStorage.getItem("winki.session");

export function App() {
  const shareToken = shareTokenFromLocation();
  const [session, setSession] = useState<Session | null>(() =>
    storedSession ? (JSON.parse(storedSession) as Session) : null,
  );
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [tree, setTree] = useState<SpaceTree | null>(null);
  const [activeDocument, setActiveDocument] = useState<DocumentDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [serverDraft, setServerDraft] = useState<DocumentDraft | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftStatus, setDraftStatus] = useState("Document");
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [dark, setDark] = useState(true);
  const [preferences, setPreferences] = useState<UserPreferences>(defaultPreferences);
  const [preferencesPolicy, setPreferencesPolicy] = useState<PreferencesPolicy | null>(null);
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState<string | null>(null);
  const [createDialog, setCreateDialog] = useState<CreateDialogState>(null);
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState>(null);
  const [rollbackDialog, setRollbackDialog] = useState<RollbackDialogState>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [permissions, setPermissions] = useState<PermissionEntry[]>([]);
  const [permissionsError, setPermissionsError] = useState<string | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [filePropertiesOpen, setFilePropertiesOpen] = useState<FilePropertiesState>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [activeFindIndex, setActiveFindIndex] = useState(0);
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [participants, setParticipants] = useState<RealtimeParticipant[]>([]);
  const realtimeSocketRef = useRef<WebSocket | null>(null);
  const realtimeClientIdRef = useRef<string | null>(null);
  const remoteDraftRef = useRef<string | null>(null);
  const autosaveBaselineRef = useRef("");

  useEffect(() => {
    if (!session) {
      return;
    }

    localStorage.setItem("winki.session", JSON.stringify(session));
    void loadSpaces(session.accessToken);
    void loadPreferences(session.accessToken);
  }, [session]);

  useEffect(() => {
    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    setDark(preferences.theme === "dark" || (preferences.theme === "system" && prefersDark));
  }, [preferences.theme]);

  useEffect(() => {
    setDraft(activeDocument?.contentMarkdown ?? "");
    setServerDraft(null);
    setDraftDirty(false);
    setDraftStatus(activeDocument ? "Document" : "Document");
    autosaveBaselineRef.current = activeDocument?.contentMarkdown ?? "";
    setShareUrl(null);
    setPermissions([]);
    setPermissionsError(null);
    setParticipants([]);
    setLiveConnected(false);
    realtimeClientIdRef.current = null;
    remoteDraftRef.current = activeDocument?.contentMarkdown ?? null;
  }, [activeDocument?.id]);

  useEffect(() => {
    if (!session || !activeDocument) {
      return;
    }

    void loadPermissions(activeDocument.id);
    void loadDocumentDraft(activeDocument.id);
  }, [session?.accessToken, activeDocument?.id]);

  useEffect(() => {
    if (!session || !activeDocument || !liveEnabled) {
      realtimeSocketRef.current?.close();
      realtimeSocketRef.current = null;
      setLiveConnected(false);
      setParticipants([]);
      return;
    }

    const socket = new WebSocket(
      realtimeUrl(`/realtime/documents/${activeDocument.id}?token=${encodeURIComponent(session.accessToken)}`),
    );
    realtimeSocketRef.current = socket;
    setLiveConnected(false);
    setStatus("Connecting live");

    socket.onopen = () => {
      setLiveConnected(true);
      setStatus("Live connected");
      socket.send(JSON.stringify({ type: "presence", status: "online" }));
    };

    socket.onmessage = (event) => {
      const message = JSON.parse(event.data) as RealtimeMessage;

      if (message.type === "ready") {
        realtimeClientIdRef.current = message.clientId;
        setParticipants(message.participants);
        return;
      }

      if (message.type === "participants") {
        setParticipants(message.participants);
        return;
      }

      if (message.type === "document.updated" && message.authorClientId !== realtimeClientIdRef.current) {
        remoteDraftRef.current = message.contentMarkdown;
        setDraft(message.contentMarkdown);
        setStatus("Live update");
        return;
      }

      if (message.type === "document.saved") {
        if (message.authorClientId !== realtimeClientIdRef.current) {
          remoteDraftRef.current = message.document.contentMarkdown;
          setDraft(message.document.contentMarkdown);
          setActiveDocument((current) =>
            current?.id === message.document.id
              ? { ...current, title: message.document.title, contentMarkdown: message.document.contentMarkdown }
              : current,
          );
        }
        setStatus(`Live saved v${message.version}`);
        return;
      }

      if (message.type === "error") {
        setError(message.error);
      }
    };

    socket.onclose = () => {
      if (realtimeSocketRef.current === socket) {
        realtimeSocketRef.current = null;
        setLiveConnected(false);
        setStatus("Live disconnected");
      }
    };
    socket.onerror = () => {
      setError("Live connection failed");
      setLiveConnected(false);
    };

    return () => {
      socket.close();
    };
  }, [session?.accessToken, activeDocument?.id, liveEnabled]);

  useEffect(() => {
    if (!activeDocument || !liveEnabled || !liveConnected) {
      return;
    }

    if (remoteDraftRef.current === draft) {
      remoteDraftRef.current = null;
      return;
    }

    const timeoutId = window.setTimeout(() => {
      sendRealtimeMessage({ type: "presence", status: draft.trim() ? "editing" : "online" });
      sendRealtimeMessage({
        type: "sync",
        title: activeDocument.title,
        contentMarkdown: draft,
      });
    }, 450);

    return () => window.clearTimeout(timeoutId);
  }, [draft, activeDocument?.id, activeDocument?.title, liveEnabled, liveConnected]);

  useEffect(() => {
    if (!session || !activeDocument || liveEnabled) {
      return;
    }

    const baseline = serverDraft?.contentMarkdown ?? activeDocument.contentMarkdown;
    const isDirty = draft !== baseline;
    setDraftDirty(isDirty);

    if (!isDirty) {
      return;
    }

    setDraftStatus("Draft pending");
    const timeoutId = window.setTimeout(() => {
      void autosaveDraft();
    }, 1200);

    return () => window.clearTimeout(timeoutId);
  }, [draft, activeDocument?.id, activeDocument?.contentMarkdown, serverDraft?.contentMarkdown, liveEnabled]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && activeDocument) {
        event.preventDefault();
        setFindOpen(true);
      }
      if (event.key === "Escape") {
        setFindOpen(false);
        setFileMenuOpen(false);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeDocument?.id]);

  useEffect(() => {
    setActiveFindIndex(0);
  }, [findQuery, activeDocument?.id]);

  useEffect(() => {
    if (!session || !tree || query.trim().length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    const timeoutId = window.setTimeout(() => {
      void searchWorkspace(query);
    }, 250);

    return () => window.clearTimeout(timeoutId);
  }, [query, session?.accessToken, tree?.space.id]);

  async function loadSpaces(token = session?.accessToken) {
    if (!token) {
      return;
    }

    try {
      setStatus("Syncing");
      setError(null);
      const response = await apiRequest<{ spaces: Space[] }>("/spaces", { token });
      setSpaces(response.spaces);

      if (!tree && response.spaces[0]) {
        await loadTree(response.spaces[0].id, token);
      }

      setStatus("Ready");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not load spaces");
    }
  }

  async function loadPreferences(token = session?.accessToken) {
    if (!token) {
      return;
    }

    try {
      const response = await apiRequest<{ preferences: UserPreferences; policy: PreferencesPolicy }>("/me/preferences", { token });
      setPreferences(response.preferences);
      setPreferencesPolicy(response.policy);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not load preferences");
    }
  }

  async function savePreferences(nextPreferences: UserPreferences) {
    if (!session) {
      return;
    }

    try {
      setStatus("Saving");
      setError(null);
      const response = await apiRequest<{ preferences: UserPreferences; policy: PreferencesPolicy }>("/me/preferences", {
        method: "PUT",
        token: session.accessToken,
        body: JSON.stringify(nextPreferences),
      });
      setPreferences(response.preferences);
      setPreferencesPolicy(response.policy);
      setStatus("Saved");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not save preferences");
    }
  }

  async function loadTree(spaceId: string, token = session?.accessToken, keepActiveDocument = false) {
    if (!token) {
      return;
    }

    try {
      setError(null);
      const response = await apiRequest<SpaceTree>(`/spaces/${spaceId}/tree`, { token });
      setTree(response);
      setExpandedFolders((current) => {
        if (current.size > 0) {
          return current;
        }
        return new Set(response.folders.filter((folder) => !folder.parentFolderId).map((folder) => folder.id));
      });
      if (!keepActiveDocument) {
        setActiveDocument(null);
      }
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not load space");
    }
  }

  async function loadDocument(documentId: string) {
    if (!session) {
      return;
    }

    try {
      setStatus("Opening");
      setError(null);
      const response = await apiRequest<{ document: DocumentDetail }>(`/documents/${documentId}`, {
        token: session.accessToken,
      });
      setActiveDocument(response.document);
      setShareUrl(null);
      setStatus("Ready");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not open document");
    }
  }

  async function refreshActiveDocument(documentId = activeDocument?.id) {
    if (!session || !documentId) {
      return;
    }

    const response = await apiRequest<{ document: DocumentDetail }>(`/documents/${documentId}`, {
      token: session.accessToken,
    });
    setActiveDocument(response.document);
  }

  async function loadDocumentDraft(documentId = activeDocument?.id) {
    if (!session || !documentId) {
      return;
    }

    try {
      const response = await apiRequest<{ draft: DocumentDraft | null }>(`/documents/${documentId}/draft`, {
        token: session.accessToken,
      });
      setServerDraft(response.draft);
      if (response.draft) {
        setDraft(response.draft.contentMarkdown);
        autosaveBaselineRef.current = response.draft.contentMarkdown;
        setDraftDirty(false);
        setDraftStatus(`Draft saved ${formatTime(response.draft.updatedAt)}`);
      } else {
        autosaveBaselineRef.current = activeDocument?.contentMarkdown ?? "";
        setDraftDirty(false);
        setDraftStatus("Document");
      }
    } catch (error) {
      setDraftStatus("Draft unavailable");
      setError(error instanceof Error ? error.message : "Could not load draft");
    }
  }

  async function autosaveDraft() {
    if (!session || !activeDocument || liveEnabled || draft === autosaveBaselineRef.current) {
      return true;
    }

    try {
      setDraftStatus("Autosaving");
      const response = await apiRequest<{ draft: DocumentDraft }>(`/documents/${activeDocument.id}/draft`, {
        method: "PUT",
        token: session.accessToken,
        body: JSON.stringify({
          title: activeDocument.title,
          contentMarkdown: draft,
          baseVersion: activeDocument.versions[0]?.version,
        }),
      });
      setServerDraft(response.draft);
      autosaveBaselineRef.current = response.draft.contentMarkdown;
      setDraftDirty(false);
      setDraftStatus(`Draft saved ${formatTime(response.draft.updatedAt)}`);
      return true;
    } catch (error) {
      setDraftStatus("Draft save failed");
      setError(error instanceof Error ? error.message : "Could not autosave draft");
      return false;
    }
  }

  async function publishDraft() {
    if (!session || !activeDocument) {
      return;
    }

    try {
      if (draftDirty) {
        const saved = await autosaveDraft();
        if (!saved) {
          return;
        }
      }

      setStatus("Publishing draft");
      setDraftStatus("Publishing");
      const response = await apiRequest<{ document: DocumentDetail; version: number }>(
        `/documents/${activeDocument.id}/draft/publish`,
        {
          method: "POST",
          token: session.accessToken,
        },
      );
      await refreshActiveDocument(response.document.id);
      setServerDraft(null);
      setDraft(response.document.contentMarkdown);
      autosaveBaselineRef.current = response.document.contentMarkdown;
      setDraftDirty(false);
      setDraftStatus(`Published v${response.version}`);
      setShareUrl(null);
      if (tree) {
        await loadTree(tree.space.id, session.accessToken, true);
      }
      setStatus("Published");
    } catch (error) {
      setStatus("Error");
      setDraftStatus("Publish failed");
      setError(error instanceof Error ? error.message : "Could not publish draft");
    }
  }

  async function discardLocalDraft() {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setDraftStatus("Discarding");
      await apiRequest<{ ok: true }>(`/documents/${activeDocument.id}/draft`, {
        method: "DELETE",
        token: session.accessToken,
      });
      const nextContent = activeDocument.contentMarkdown;
      setDraft(nextContent);
      setServerDraft(null);
      autosaveBaselineRef.current = nextContent;
      setDraftDirty(false);
      setDraftStatus("Document");
    } catch (error) {
      setDraftStatus("Discard failed");
      setError(error instanceof Error ? error.message : "Could not discard draft");
    }
  }

  function sendRealtimeMessage(payload: unknown) {
    const socket = realtimeSocketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }

    socket.send(JSON.stringify(payload));
    return true;
  }

  async function loadPermissions(documentId = activeDocument?.id) {
    if (!session || !documentId) {
      return;
    }

    try {
      setPermissionsError(null);
      const params = new URLSearchParams({ targetType: "DOCUMENT", targetId: documentId });
      const response = await apiRequest<{ permissions: PermissionEntry[] }>(`/permissions?${params.toString()}`, {
        token: session.accessToken,
      });
      setPermissions(response.permissions);
    } catch (error) {
      setPermissions([]);
      setPermissionsError(error instanceof Error ? error.message : "Could not load permissions");
    }
  }

  async function upsertDocumentPermission(input: {
    role: NonNullable<PermissionEntry["role"]>;
    action: PermissionAction;
    allow: boolean;
  }) {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setStatus("Saving access");
      setError(null);
      setPermissionsError(null);
      await apiRequest<{ permission: PermissionEntry }>("/permissions", {
        method: "PUT",
        token: session.accessToken,
        body: JSON.stringify({
          targetType: "DOCUMENT",
          targetId: activeDocument.id,
          role: input.role,
          action: input.action,
          allow: input.allow,
        }),
      });
      await loadPermissions(activeDocument.id);
      setStatus("Access saved");
    } catch (error) {
      setStatus("Error");
      setPermissionsError(error instanceof Error ? error.message : "Could not save access");
    }
  }

  async function deleteDocumentPermission(permission: PermissionEntry) {
    if (!session) {
      return;
    }

    try {
      setStatus("Deleting access");
      setError(null);
      await apiRequest<{ ok: true }>(`/permissions/${permission.id}`, {
        method: "DELETE",
        token: session.accessToken,
      });
      await loadPermissions(permission.targetId);
      setStatus("Access deleted");
    } catch (error) {
      setStatus("Error");
      setPermissionsError(error instanceof Error ? error.message : "Could not delete access");
    }
  }

  async function searchWorkspace(value: string) {
    if (!session || !tree) {
      return;
    }

    try {
      setSearching(true);
      const params = new URLSearchParams({
        q: value,
        spaceId: tree.space.id,
        limit: "12",
      });
      const response = await apiRequest<{ results: SearchResult[] }>(`/search?${params.toString()}`, {
        token: session.accessToken,
      });
      setSearchResults(response.results);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  }

  async function openSearchResult(result: SearchResult) {
    const documentId = result.targetType === "DOCUMENT" ? result.targetId : result.documentId;
    if (documentId) {
      await loadDocument(documentId);
    }
  }

  async function saveDocument() {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setStatus("Saving");
      setError(null);
      if (!liveEnabled && (serverDraft || draftDirty)) {
        await publishDraft();
        return;
      }

      if (
        liveEnabled &&
        sendRealtimeMessage({
          type: "save",
          title: activeDocument.title,
          contentMarkdown: draft,
          baseVersion: activeDocument.versions[0]?.version,
        })
      ) {
        window.setTimeout(() => {
          void refreshActiveDocument(activeDocument.id);
        }, 600);
        setStatus("Live save sent");
        return;
      }

      const response = await apiRequest<{ document: DocumentDetail }>(`/documents/${activeDocument.id}`, {
        method: "PATCH",
        token: session.accessToken,
        body: JSON.stringify({ contentMarkdown: draft }),
      });
      await refreshActiveDocument(response.document.id);
      setShareUrl(null);
      setStatus("Saved");
      if (tree) {
        await loadTree(tree.space.id, session.accessToken, true);
      }
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not save document");
    }
  }

  async function updateDocumentMetadata(input: { title: string; description: string | null; tags: string[] }) {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setStatus("Saving");
      setError(null);
      const response = await apiRequest<{ document: DocumentDetail }>(`/documents/${activeDocument.id}`, {
        method: "PATCH",
        token: session.accessToken,
        body: JSON.stringify(input),
      });
      await refreshActiveDocument(response.document.id);
      setShareUrl(null);
      setStatus("Saved");
      if (tree) {
        await loadTree(tree.space.id, session.accessToken, true);
      }
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not save details");
    }
  }

  async function uploadAttachment(file: File) {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setStatus("Uploading");
      setError(null);
      const formData = new FormData();
      formData.append("file", file);
      await apiRequest<{ attachment: Attachment }>(`/documents/${activeDocument.id}/attachments`, {
        method: "POST",
        token: session.accessToken,
        body: formData,
      });
      await refreshActiveDocument(activeDocument.id);
      setStatus("Uploaded");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not upload attachment");
    }
  }

  async function downloadAttachment(attachment: Attachment) {
    if (!session) {
      return;
    }

    try {
      setStatus("Downloading");
      setError(null);
      const response = await fetch(apiUrl(`/attachments/${attachment.id}/download`), {
        headers: { authorization: `Bearer ${session.accessToken}` },
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error ?? "Download failed");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filenameFromDisposition(response.headers.get("content-disposition")) ?? attachment.filename;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setStatus("Downloaded");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not download attachment");
    }
  }

  async function deleteAttachment() {
    if (!session || !activeDocument || !deleteDialog || deleteDialog.type !== "attachment") {
      return;
    }

    try {
      setStatus("Deleting");
      setError(null);
      await apiRequest<{ ok: true }>(`/attachments/${deleteDialog.attachment.id}`, {
        method: "DELETE",
        token: session.accessToken,
      });
      await refreshActiveDocument(activeDocument.id);
      setDeleteDialog(null);
      setStatus("Deleted");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not delete attachment");
    }
  }

  async function createItem(name: string) {
    if (!session || !tree || !createDialog) {
      return;
    }

    setStatus("Creating");
    setError(null);

    if (createDialog.type === "folder") {
      const siblingSlugs = tree.folders
        .filter((folder) => folder.parentFolderId === createDialog.parentFolderId)
        .map((folder) => folder.slug);

      await apiRequest<{ folder: Folder }>(`/spaces/${tree.space.id}/folders`, {
        method: "POST",
        token: session.accessToken,
        body: JSON.stringify({
          name,
          slug: uniqueSlug(name, siblingSlugs),
          parentFolderId: createDialog.parentFolderId ?? undefined,
          position: 0,
        }),
      });
      await loadTree(tree.space.id, session.accessToken, true);
      setStatus("Created");
      return;
    }

    const siblingSlugs = tree.documents
      .filter((document) => document.folderId === createDialog.parentFolderId)
      .map((document) => document.slug);

    const response = await apiRequest<{ document: DocumentDetail }>(`/spaces/${tree.space.id}/documents`, {
      method: "POST",
      token: session.accessToken,
      body: JSON.stringify({
        title: name,
        slug: uniqueSlug(name, siblingSlugs),
        folderId: createDialog.parentFolderId ?? undefined,
        contentMarkdown: `# ${name}\n`,
        tags: [],
      }),
    });
    await loadTree(tree.space.id, session.accessToken, true);
    setActiveDocument(response.document);
    setShareUrl(null);
    setStatus("Created");
  }

  async function exportDocument(format: ExportFormat) {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setStatus("Exporting");
      setError(null);
      if (format === "html") {
        downloadTextFile(
          `${activeDocument.slug}.html`,
          `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(activeDocument.title)}</title></head><body>${documentHtml(draft)}</body></html>`,
          "text/html;charset=utf-8",
        );
        setStatus("Exported");
        return;
      }

      const response = await fetch(apiUrl(`/documents/${activeDocument.id}/export?format=${format}`), {
        headers: { authorization: `Bearer ${session.accessToken}` },
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error ?? "Export failed");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filenameFromDisposition(response.headers.get("content-disposition")) ?? `${activeDocument.slug}.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setStatus("Exported");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not export document");
    }
  }

  async function createShareLink() {
    if (!session || !activeDocument) {
      return;
    }

    try {
      setStatus("Sharing");
      setError(null);
      const response = await apiRequest<{ url: string }>("/shares", {
        method: "POST",
        token: session.accessToken,
        body: JSON.stringify({ targetType: "DOCUMENT", targetId: activeDocument.id }),
      });
      setShareUrl(response.url);
      try {
        await navigator.clipboard?.writeText(response.url);
        setStatus("Link copied");
      } catch {
        setStatus("Link created");
      }
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not create share link");
    }
  }

  async function rollbackDocumentVersion() {
    if (!session || !activeDocument || !rollbackDialog) {
      return;
    }

    try {
      setStatus("Rolling back");
      setError(null);
      const response = await apiRequest<{ document: DocumentDetail }>(
        `/documents/${activeDocument.id}/versions/${rollbackDialog.version}/rollback`,
        {
          method: "POST",
          token: session.accessToken,
        },
      );
      await refreshActiveDocument(response.document.id);
      setShareUrl(null);
      if (tree) {
        await loadTree(tree.space.id, session.accessToken, true);
      }
      setRollbackDialog(null);
      setStatus("Rolled back");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not roll back version");
    }
  }

  async function deleteDocument() {
    if (!session || !tree || !deleteDialog || deleteDialog.type !== "document") {
      return;
    }

    try {
      setStatus("Deleting");
      setError(null);
      await apiRequest<{ ok: true }>(`/documents/${deleteDialog.document.id}`, {
        method: "DELETE",
        token: session.accessToken,
      });
      setActiveDocument(null);
      setDraft("");
      await loadTree(tree.space.id, session.accessToken, true);
      setStatus("Deleted");
      setDeleteDialog(null);
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not delete document");
    }
  }

  async function deleteFolder() {
    if (!session || !tree || !deleteDialog || deleteDialog.type !== "folder") {
      return;
    }

    const folder = deleteDialog.folder;
    const deletedFolderIds = collectFolderIds(tree.folders, folder.id);

    try {
      setStatus("Deleting");
      setError(null);
      await apiRequest<{ ok: true }>(`/folders/${folder.id}`, {
        method: "DELETE",
        token: session.accessToken,
      });
      if (activeDocument?.folderId && deletedFolderIds.includes(activeDocument.folderId)) {
        setActiveDocument(null);
        setDraft("");
      }
      await loadTree(tree.space.id, session.accessToken, true);
      setStatus("Deleted");
      setDeleteDialog(null);
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not delete folder");
    }
  }

  function logout() {
    localStorage.removeItem("winki.session");
    setSession(null);
    setSpaces([]);
    setTree(null);
    setActiveDocument(null);
  }

  if (shareToken) {
    return <SharedView token={shareToken} />;
  }

  if (!session) {
    return <LoginScreen onLogin={setSession} error={error} setError={setError} />;
  }

  const visibleDocuments = filterDocuments(tree?.documents ?? [], query);
  const rootDocuments = visibleDocuments.filter((document) => !document.folderId);
  const findMatches = findDocumentMatches(draft, findQuery);
  const densityClass =
    preferences.density === "compact" ? "text-[14px]" : preferences.density === "spacious" ? "text-[16px]" : "text-[15px]";

  return (
    <main className={cn("min-h-screen bg-[#101216] text-[#d7dce5]", densityClass, !dark && "bg-neutral-100 text-neutral-950")}>
      <div className="flex h-screen min-h-0 flex-col md:flex-row">
        <aside
          className={cn(
            "flex h-[44vh] min-h-0 w-full shrink-0 flex-col border-b border-[#252a33] bg-[#171a21] transition-[width] duration-150 md:h-auto md:w-[300px] md:border-b-0 md:border-r",
            !dark && "border-neutral-200 bg-white",
            collapsed && "h-14 md:h-auto md:w-[64px]",
          )}
        >
          <div className={cn("flex h-11 items-center gap-2 border-b border-[#252a33] px-2", !dark && "border-neutral-200")}>
            <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={() => setCollapsed(!collapsed)} title="Toggle sidebar">
              {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            </button>
            {!collapsed && <strong className="text-sm font-semibold tracking-wide">Winki</strong>}
          </div>

          {!collapsed && (
            <>
              <div className={cn("border-b border-[#252a33] p-2", !dark && "border-neutral-200")}>
                <label className="flex h-8 items-center gap-2 rounded bg-[#101216] px-2 text-[#9aa4b2] ring-1 ring-[#252a33] focus-within:ring-[#5d7cfa]">
                  <Search size={16} />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search"
                    className="min-w-0 flex-1 bg-transparent text-sm text-[#d7dce5] outline-none placeholder:text-[#6f7785]"
                  />
                </label>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    className="inline-flex h-8 items-center justify-center gap-2 rounded px-2 text-sm text-[#cbd3df] hover:bg-[#252a33] disabled:opacity-50"
                    disabled={!tree}
                    onClick={() => setCreateDialog({ type: "folder", parentFolderId: null })}
                    title="New folder"
                  >
                    <FolderPlus size={16} />
                    <span className="truncate">Folder</span>
                  </button>
                  <button
                    className="inline-flex h-8 items-center justify-center gap-2 rounded px-2 text-sm text-[#cbd3df] hover:bg-[#252a33] disabled:opacity-50"
                    disabled={!tree}
                    onClick={() => setCreateDialog({ type: "document", parentFolderId: null })}
                    title="New document"
                  >
                    <FilePlus size={16} />
                    <span className="truncate">Document</span>
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div className="mb-2 px-2 text-xs font-medium uppercase tracking-wide text-[#6f7785]">Explorer</div>
                <div className="mb-3 grid gap-1">
                  {spaces.map((space) => (
                    <button
                      key={space.id}
                      onClick={() => void loadTree(space.id)}
                      className={cn(
                        "flex h-8 items-center gap-2 rounded px-2 text-left text-sm text-[#cbd3df] hover:bg-[#252a33]",
                        tree?.space.id === space.id && "bg-[#2f3542] text-white hover:bg-[#2f3542]",
                      )}
                    >
                      <FolderIcon size={16} />
                      <span className="truncate">{space.name}</span>
                    </button>
                  ))}
                </div>

                {tree && (
                  <>
                    {query.trim().length >= 2 && (
                      <SearchResults
                        results={searchResults}
                        searching={searching}
                        onOpen={(result) => void openSearchResult(result)}
                      />
                    )}
                    <TreeList
                      folders={tree.folders}
                      documents={visibleDocuments}
                      rootDocuments={rootDocuments}
                      activeDocumentId={activeDocument?.id}
                      onDocumentClick={(id) => void loadDocument(id)}
                      onCreateFolder={(parentFolderId) => setCreateDialog({ type: "folder", parentFolderId })}
                      onCreateDocument={(parentFolderId) => setCreateDialog({ type: "document", parentFolderId })}
                      onDeleteFolder={(folder) => setDeleteDialog({ type: "folder", folder })}
                      expandedFolders={expandedFolders}
                      onToggleFolder={(folderId) =>
                        setExpandedFolders((current) => {
                          const next = new Set(current);
                          if (next.has(folderId)) {
                            next.delete(folderId);
                          } else {
                            next.add(folderId);
                          }
                          return next;
                        })
                      }
                    />
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className={cn("flex min-h-11 items-center justify-between gap-2 border-b border-[#252a33] bg-[#11141a] px-3 py-1 md:h-11 md:py-0", !dark && "border-neutral-200 bg-white")}>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{activeDocument?.title ?? tree?.space.name ?? "Workspace"}</div>
              <div className="text-xs text-[#6f7785]">{status}</div>
            </div>
            <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
              <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={() => void loadSpaces()} title="Refresh">
                <RefreshCw size={16} />
              </button>
              <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={() => setDark(!dark)} title="Theme">
                {dark ? <Sun size={16} /> : <Moon size={16} />}
              </button>
              <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={() => setSettingsOpen(true)} title="Settings">
                <Settings size={16} />
              </button>
              <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={logout} title="Logout">
                <LogOut size={16} />
              </button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-auto">
            {error && (
              <div className="border-b border-[#252a33] bg-[#171a21] px-4 py-2 text-sm text-[#cbd3df]">
                <span className="font-medium">Error:</span> {error}
              </div>
            )}
            {activeDocument ? (
              <DocumentSurface
                document={activeDocument}
                draft={draft}
                setDraft={setDraft}
                onSave={() => void saveDocument()}
                onDelete={() => setDeleteDialog({ type: "document", document: activeDocument })}
                onExport={(format) => void exportDocument(format)}
                onShare={() => void createShareLink()}
                onRollback={(version) => setRollbackDialog({ version })}
                onUpdateMetadata={(input) => void updateDocumentMetadata(input)}
                onUploadAttachment={(file) => void uploadAttachment(file)}
                onDownloadAttachment={(attachment) => void downloadAttachment(attachment)}
                onDeleteAttachment={(attachment) => setDeleteDialog({ type: "attachment", attachment })}
                editorFontSize={preferences.editorFontSize}
                shareUrl={shareUrl}
                participants={participants}
                liveEnabled={liveEnabled}
                liveConnected={liveConnected}
                onToggleLive={() => setLiveEnabled((value) => !value)}
                permissions={permissions}
                permissionsError={permissionsError}
                onAddPermission={(input) => void upsertDocumentPermission(input)}
                onDeletePermission={(permission) => void deleteDocumentPermission(permission)}
                draftStatus={draftStatus}
                draftDirty={draftDirty}
                hasServerDraft={Boolean(serverDraft)}
                onPublishDraft={() => void publishDraft()}
                onDiscardDraft={discardLocalDraft}
                fileMenuOpen={fileMenuOpen}
                setFileMenuOpen={setFileMenuOpen}
                onOpenProperties={setFilePropertiesOpen}
                findOpen={findOpen}
                setFindOpen={setFindOpen}
                findQuery={findQuery}
                setFindQuery={setFindQuery}
                findMatches={findMatches}
                activeFindIndex={activeFindIndex}
                setActiveFindIndex={setActiveFindIndex}
              />
            ) : (
              <div className="grid h-full place-items-center px-4 py-6 md:px-6">
                <div className="w-full max-w-md rounded border border-[#252a33] bg-[#171a21] p-6 text-center">
                  <FileText className="mx-auto mb-3 text-[#6f7785]" size={28} />
                  <h1 className="text-base font-semibold">{tree ? tree.space.name : "No space selected"}</h1>
                  <p className="mt-1 text-sm text-[#8b95a5]">{tree ? "Select a document from the explorer." : "Create or choose a space to begin."}</p>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
      {createDialog && (
        <CreateItemDialog
          type={createDialog.type}
          parentFolderName={tree?.folders.find((folder) => folder.id === createDialog.parentFolderId)?.name ?? null}
          onClose={() => setCreateDialog(null)}
          onSubmit={async (name) => {
            try {
              await createItem(name);
              setCreateDialog(null);
            } catch (error) {
              setStatus("Error");
              setError(error instanceof Error ? error.message : "Could not create item");
              throw error;
            }
          }}
        />
      )}
      {deleteDialog && (
        <ConfirmDialog
          title={deleteDialog.type === "folder" ? "Delete folder" : "Delete document"}
          body={
            deleteDialog.type === "folder"
              ? `Delete "${deleteDialog.folder.name}" and its nested content?`
              : deleteDialog.type === "attachment"
                ? `Delete "${deleteDialog.attachment.filename}"?`
                : `Delete "${deleteDialog.document.title}"?`
          }
          confirmLabel="Delete"
          pendingLabel="Deleting"
          onClose={() => setDeleteDialog(null)}
          onConfirm={() =>
            deleteDialog.type === "folder"
              ? deleteFolder()
              : deleteDialog.type === "attachment"
                ? deleteAttachment()
                : deleteDocument()
          }
        />
      )}
      {rollbackDialog && (
        <ConfirmDialog
          title="Restore version"
          body={`Restore version ${rollbackDialog.version} as the current document?`}
          confirmLabel="Restore"
          pendingLabel="Restoring"
          onClose={() => setRollbackDialog(null)}
          onConfirm={() => rollbackDocumentVersion()}
        />
      )}
      {settingsOpen && session && (
        <SettingsDialog
          session={session}
          preferences={preferences}
          policy={preferencesPolicy}
          onClose={() => setSettingsOpen(false)}
          onSavePreferences={(nextPreferences) => void savePreferences(nextPreferences)}
        />
      )}
      {filePropertiesOpen && activeDocument && (
        <FilePropertiesDialog
          view={filePropertiesOpen}
          document={activeDocument}
          permissions={permissions}
          attachments={activeDocument.attachments ?? []}
          onClose={() => setFilePropertiesOpen(null)}
          onRollback={(version) => setRollbackDialog({ version })}
        />
      )}
    </main>
  );
}

function LoginScreen(props: {
  onLogin: (session: Session) => void;
  error: string | null;
  setError: (error: string | null) => void;
}) {
  const [screen, setScreen] = useState<"login" | "register">("login");
  const [nickname, setNickname] = useState("");
  const [email, setEmail] = useState("");
  const [identifier, setIdentifier] = useState("admin");
  const [password, setPassword] = useState("ChangeMe123!");
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    props.setError(null);
    setLoading(true);

    try {
      if (screen === "register") {
        await apiRequest<{ user: AuthUser }>("/auth/register", {
          method: "POST",
          body: JSON.stringify({ nickname, email, password }),
        });
      }

      const session = await apiRequest<Session>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier: screen === "register" ? email : identifier, password }),
      });
      props.onLogin(session);
    } catch (error) {
      props.setError(error instanceof Error ? error.message : screen === "register" ? "Registration failed" : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#101216] px-4 text-[#d7dce5]">
      <form onSubmit={onSubmit} className="w-full max-w-sm rounded border border-[#2c3340] bg-[#171a21] p-5 shadow-2xl">
        <div className="mb-5">
          <h1 className="text-lg font-semibold">Winki</h1>
          <p className="mt-1 text-sm text-[#8b95a5]">{screen === "login" ? "Sign in" : "Create an account"}</p>
        </div>
        <div className="mb-4 grid grid-cols-2 rounded bg-[#101216] p-0.5 text-sm">
          <button
            type="button"
            className={cn("h-8 rounded text-[#8b95a5]", screen === "login" && "bg-[#252a33] text-[#e6eaf1]")}
            onClick={() => {
              setScreen("login");
              props.setError(null);
            }}
          >
            Sign in
          </button>
          <button
            type="button"
            className={cn("h-8 rounded text-[#8b95a5]", screen === "register" && "bg-[#252a33] text-[#e6eaf1]")}
            onClick={() => {
              setScreen("register");
              props.setError(null);
            }}
          >
            Register
          </button>
        </div>
        <div className="grid gap-3">
          {screen === "register" && (
            <label className="grid gap-1 text-sm">
              <span className="font-medium">Nickname</span>
              <input className="h-10 rounded border border-[#2c3340] bg-[#101216] px-3 outline-none focus:border-[#5d7cfa]" value={nickname} onChange={(event) => setNickname(event.target.value)} />
            </label>
          )}
          <label className="grid gap-1 text-sm">
            <span className="font-medium">{screen === "login" ? "Email or login" : "Email"}</span>
            <input
              className="h-10 rounded border border-[#2c3340] bg-[#101216] px-3 outline-none focus:border-[#5d7cfa]"
              value={screen === "login" ? identifier : email}
              onChange={(event) => (screen === "login" ? setIdentifier(event.target.value) : setEmail(event.target.value))}
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Password</span>
            <input className="h-10 rounded border border-[#2c3340] bg-[#101216] px-3 outline-none focus:border-[#5d7cfa]" type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
        </div>
        {props.error && <div className="mt-3 rounded border border-[#3a4252] bg-[#101216] px-3 py-2 text-sm">{props.error}</div>}
        <button className="mt-5 h-10 w-full rounded bg-[#5d7cfa] px-4 text-sm font-medium text-white disabled:opacity-60" disabled={loading}>
          {loading ? (screen === "register" ? "Creating" : "Signing in") : screen === "register" ? "Create account" : "Sign in"}
        </button>
      </form>
    </main>
  );
}

function SharedView(props: { token: string }) {
  const [target, setTarget] = useState<{
    type: string;
    document?: DocumentDetail;
    folder?: Folder & { documents?: DocumentListItem[] };
    space?: Space & { documents?: DocumentListItem[]; folders?: Folder[] };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function loadShare() {
      try {
        const response = await apiRequest<{ target: NonNullable<typeof target> }>(`/share/${props.token}`);
        setTarget(response.target);
      } catch (error) {
        setError(error instanceof Error ? error.message : "Share link is unavailable");
      }
    }

    void loadShare();
  }, [props.token]);

  return (
    <main className="min-h-screen bg-neutral-100 px-5 py-6 text-neutral-950">
      <div className="mx-auto max-w-4xl">
        <div className="mb-5 flex items-center justify-between gap-3 border-b border-neutral-200 pb-4">
          <strong className="text-sm">Winki</strong>
          <span className="text-xs uppercase text-neutral-500">Shared</span>
        </div>
        {error && <div className="rounded border border-neutral-200 bg-white p-4 text-sm">{error}</div>}
        {!error && !target && <div className="rounded border border-neutral-200 bg-white p-4 text-sm">Loading</div>}
        {target?.document && (
          <article className="rounded border border-neutral-200 bg-white p-5">
            <h1 className="break-words text-2xl font-semibold">{target.document.title}</h1>
            {target.document.description && <p className="mt-2 text-sm text-neutral-600">{target.document.description}</p>}
            <pre className="mt-5 whitespace-pre-wrap text-sm leading-6">{target.document.contentMarkdown}</pre>
          </article>
        )}
        {target?.folder && (
          <section className="rounded border border-neutral-200 bg-white p-5">
            <h1 className="text-2xl font-semibold">{target.folder.name}</h1>
            <SharedDocumentList documents={target.folder.documents ?? []} />
          </section>
        )}
        {target?.space && (
          <section className="rounded border border-neutral-200 bg-white p-5">
            <h1 className="text-2xl font-semibold">{target.space.name}</h1>
            {target.space.description && <p className="mt-2 text-sm text-neutral-600">{target.space.description}</p>}
            <SharedDocumentList documents={target.space.documents ?? []} />
          </section>
        )}
      </div>
    </main>
  );
}

function SharedDocumentList(props: { documents: DocumentListItem[] }) {
  return (
    <div className="mt-5 grid gap-2">
      {props.documents.length === 0 && <div className="text-sm text-neutral-500">No documents</div>}
      {props.documents.map((document) => (
        <div key={document.id} className="flex items-center gap-2 rounded border border-neutral-200 px-3 py-2 text-sm">
          <FileText size={15} />
          <span className="truncate">{document.title}</span>
        </div>
      ))}
    </div>
  );
}

function SearchResults(props: {
  results: SearchResult[];
  searching: boolean;
  onOpen: (result: SearchResult) => void;
}) {
  return (
    <div className="mb-3 border-b border-neutral-200 pb-3">
      <div className="mb-2 px-2 text-xs font-medium uppercase text-neutral-500">Search</div>
      <div className="grid gap-1">
        {props.searching && <div className="px-2 py-1 text-sm text-neutral-500">Searching</div>}
        {!props.searching && props.results.length === 0 && <div className="px-2 py-1 text-sm text-neutral-500">No results</div>}
        {props.results.map((result) => (
          <button
            key={`${result.targetType}-${result.targetId}`}
            className="flex min-h-10 w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-neutral-100"
            onClick={() => props.onOpen(result)}
          >
            {result.targetType === "ATTACHMENT" ? <Paperclip className="shrink-0" size={15} /> : <FileText className="shrink-0" size={15} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{result.title}</span>
              <span className="block truncate text-xs text-neutral-500">{result.targetType.toLowerCase()}</span>
            </span>
            <ExternalLink className="shrink-0 text-neutral-400" size={13} />
          </button>
        ))}
      </div>
    </div>
  );
}

function TreeList(props: {
  folders: Folder[];
  documents: DocumentListItem[];
  rootDocuments: DocumentListItem[];
  activeDocumentId?: string;
  onDocumentClick: (id: string) => void;
  onCreateFolder: (parentFolderId: string) => void;
  onCreateDocument: (parentFolderId: string) => void;
  onDeleteFolder: (folder: Folder) => void;
  expandedFolders: Set<string>;
  onToggleFolder: (folderId: string) => void;
}) {
  const rootFolders = props.folders.filter((folder) => !folder.parentFolderId);

  return (
    <div className="grid gap-1">
      {rootFolders.map((folder) => (
        <FolderNode key={folder.id} folder={folder} {...props} depth={0} />
      ))}
      {props.rootDocuments.map((document) => (
        <DocumentRow key={document.id} document={document} active={props.activeDocumentId === document.id} depth={0} onClick={props.onDocumentClick} />
      ))}
    </div>
  );
}

function FolderNode(props: {
  folder: Folder;
  folders: Folder[];
  documents: DocumentListItem[];
  activeDocumentId?: string;
  onDocumentClick: (id: string) => void;
  onCreateFolder: (parentFolderId: string) => void;
  onCreateDocument: (parentFolderId: string) => void;
  onDeleteFolder: (folder: Folder) => void;
  expandedFolders: Set<string>;
  onToggleFolder: (folderId: string) => void;
  depth: number;
}) {
  const childFolders = props.folders.filter((folder) => folder.parentFolderId === props.folder.id);
  const childDocuments = props.documents.filter((document) => document.folderId === props.folder.id);
  const isOpen = props.expandedFolders.has(props.folder.id);
  const hasChildren = childFolders.length > 0 || childDocuments.length > 0;

  return (
    <div>
      <div className="group flex h-7 items-center gap-1 rounded px-2 text-sm text-[#b8c1cf] hover:bg-[#252a33]" style={{ paddingLeft: 8 + props.depth * 14 }}>
        <button
          className="grid size-5 shrink-0 place-items-center rounded hover:bg-[#343b49]"
          onClick={() => props.onToggleFolder(props.folder.id)}
          title={isOpen ? "Collapse folder" : "Expand folder"}
        >
          <ChevronRight className={cn("transition-transform duration-150", isOpen && "rotate-90", !hasChildren && "opacity-30")} size={14} />
        </button>
        <FolderIcon className="shrink-0" size={15} />
        <span className="min-w-0 flex-1 truncate">{props.folder.name}</span>
        <button
          className="grid size-6 shrink-0 place-items-center rounded opacity-70 hover:bg-[#343b49] hover:opacity-100 md:opacity-0 md:group-hover:opacity-100"
          onClick={() => props.onCreateDocument(props.folder.id)}
          aria-label={`New document in ${props.folder.name}`}
          title="New document"
        >
          <FilePlus size={14} />
        </button>
        <button
          className="grid size-6 shrink-0 place-items-center rounded opacity-70 hover:bg-[#343b49] hover:opacity-100 md:opacity-0 md:group-hover:opacity-100"
          onClick={() => props.onCreateFolder(props.folder.id)}
          aria-label={`New folder in ${props.folder.name}`}
          title="New folder"
        >
          <FolderPlus size={14} />
        </button>
        <button
          className="grid size-6 shrink-0 place-items-center rounded opacity-70 hover:bg-[#343b49] hover:opacity-100 md:opacity-0 md:group-hover:opacity-100"
          onClick={() => props.onDeleteFolder(props.folder)}
          aria-label={`Delete ${props.folder.name}`}
          title="Delete folder"
        >
          <Trash2 size={14} />
        </button>
      </div>
      {isOpen && (
        <>
          {childFolders.map((folder) => (
            <FolderNode key={folder.id} {...props} folder={folder} depth={props.depth + 1} />
          ))}
          {childDocuments.map((document) => (
            <DocumentRow key={document.id} document={document} active={props.activeDocumentId === document.id} depth={props.depth + 1} onClick={props.onDocumentClick} />
          ))}
        </>
      )}
    </div>
  );
}

function DocumentRow(props: {
  document: DocumentListItem;
  active: boolean;
  depth: number;
  onClick: (id: string) => void;
}) {
  return (
    <button
      onClick={() => props.onClick(props.document.id)}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded px-2 text-left text-sm text-[#b8c1cf] hover:bg-[#252a33]",
        props.active && "bg-[#3a4252] text-white hover:bg-[#3a4252]",
      )}
      style={{ paddingLeft: 10 + props.depth * 14 }}
    >
      <FileText size={15} />
      <span className="truncate">{props.document.title}</span>
    </button>
  );
}

function DocumentSurface(props: {
  document: DocumentDetail;
  draft: string;
  setDraft: (value: string) => void;
  onSave: () => void;
  onDelete: () => void;
  onExport: (format: ExportFormat) => void;
  onShare: () => void;
  onRollback: (version: number) => void;
  onUpdateMetadata: (input: { title: string; description: string | null; tags: string[] }) => void;
  onUploadAttachment: (file: File) => void;
  onDownloadAttachment: (attachment: Attachment) => void;
  onDeleteAttachment: (attachment: Attachment) => void;
  editorFontSize: number;
  shareUrl: string | null;
  participants: RealtimeParticipant[];
  liveEnabled: boolean;
  liveConnected: boolean;
  onToggleLive: () => void;
  permissions: PermissionEntry[];
  permissionsError: string | null;
  onAddPermission: (input: { role: NonNullable<PermissionEntry["role"]>; action: PermissionAction; allow: boolean }) => void;
  onDeletePermission: (permission: PermissionEntry) => void;
  draftStatus: string;
  draftDirty: boolean;
  hasServerDraft: boolean;
  onPublishDraft: () => void;
  onDiscardDraft: () => void;
  fileMenuOpen: boolean;
  setFileMenuOpen: (open: boolean) => void;
  onOpenProperties: (state: FilePropertiesState) => void;
  findOpen: boolean;
  setFindOpen: (open: boolean) => void;
  findQuery: string;
  setFindQuery: (value: string) => void;
  findMatches: DocumentFindMatch[];
  activeFindIndex: number;
  setActiveFindIndex: (index: number) => void;
}) {
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-[#101216]">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[#252a33] bg-[#11141a] px-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-[#e6eaf1]">{props.document.title}.md</div>
          <div className="truncate text-xs text-[#6f7785]">{props.draftStatus}</div>
        </div>
        <div className="relative flex shrink-0 items-center gap-1">
            <RealtimeBadge
              participants={props.participants}
              liveEnabled={props.liveEnabled}
              liveConnected={props.liveConnected}
              onToggleLive={props.onToggleLive}
            />
            <DraftBadge
              status={props.draftStatus}
              dirty={props.draftDirty}
              hasServerDraft={props.hasServerDraft}
              onPublish={props.onPublishDraft}
              onDiscard={props.onDiscardDraft}
            />
            <button onClick={() => props.setFindOpen(true)} className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" title="Find in document">
              <Search size={15} />
            </button>
            <button onClick={props.onSave} className="inline-flex h-8 items-center gap-2 rounded px-2 text-sm text-[#cbd3df] hover:bg-[#252a33]" title="Save">
              <Save size={15} />
              Save
            </button>
            <button
              onClick={() => props.setFileMenuOpen(!props.fileMenuOpen)}
              className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]"
              title="File menu"
            >
              <EllipsisVertical size={16} />
            </button>
            {props.fileMenuOpen && (
              <FileMenu
                onClose={() => props.setFileMenuOpen(false)}
                onShare={props.onShare}
                onExport={props.onExport}
                onOpenProperties={props.onOpenProperties}
                onDelete={props.onDelete}
              />
            )}
          </div>
        </div>
      {props.findOpen && (
        <DocumentFindBar
          query={props.findQuery}
          setQuery={props.setFindQuery}
          matches={props.findMatches}
          activeIndex={props.activeFindIndex}
          setActiveIndex={props.setActiveFindIndex}
          onClose={() => props.setFindOpen(false)}
        />
      )}
      <MarkdownCanvas
        value={props.draft}
        onChange={props.setDraft}
        fontSize={props.editorFontSize}
        findQuery={props.findQuery}
        activeFindMatch={props.findMatches[props.activeFindIndex]}
      />
      {props.shareUrl && <div className="border-t border-[#252a33] px-4 py-2 text-xs text-[#8b95a5]">{props.shareUrl}</div>}
    </div>
  );
}

function FileMenu(props: {
  onClose: () => void;
  onShare: () => void;
  onExport: (format: ExportFormat) => void;
  onOpenProperties: (state: FilePropertiesState) => void;
  onDelete: () => void;
}) {
  function action(callback: () => void) {
    callback();
    props.onClose();
  }

  return (
    <div className="absolute right-0 top-9 z-20 w-56 rounded border border-[#2c3340] bg-[#171a21] p-1 text-sm text-[#d7dce5] shadow-xl">
      <button className="flex h-8 w-full items-center gap-2 rounded px-2 text-left hover:bg-[#252a33]" onClick={() => action(() => props.onOpenProperties("versions"))}>
        <History size={14} />
        Version History
      </button>
      <button className="flex h-8 w-full items-center gap-2 rounded px-2 text-left hover:bg-[#252a33]" onClick={() => action(() => props.onOpenProperties("settings"))}>
        <FileCog size={14} />
        File Settings
      </button>
      <button className="flex h-8 w-full items-center gap-2 rounded px-2 text-left hover:bg-[#252a33]" onClick={() => action(() => props.onOpenProperties("properties"))}>
        <Info size={14} />
        File Properties
      </button>
      <button className="flex h-8 w-full items-center gap-2 rounded px-2 text-left hover:bg-[#252a33]" onClick={() => action(props.onShare)}>
        <Copy size={14} />
        Copy Link
      </button>
      <div className="my-1 border-t border-[#2c3340]" />
      <div className="px-2 py-1 text-xs uppercase tracking-wide text-[#6f7785]">Export</div>
      {[
        ["pdf", "Export as PDF"],
        ["md", "Export as Markdown"],
        ["html", "Export as HTML"],
        ["txt", "Export as Text"],
        ["docx", "Export as DOCX"],
        ["zip", "Export with attachments"],
      ].map(([format, label]) => (
        <button key={format} className="flex h-8 w-full items-center gap-2 rounded px-2 text-left hover:bg-[#252a33]" onClick={() => action(() => props.onExport(format as ExportFormat))}>
          <Download size={14} />
          {label}
        </button>
      ))}
      <div className="my-1 border-t border-[#2c3340]" />
      <button className="flex h-8 w-full items-center gap-2 rounded px-2 text-left text-[#ff8b8b] hover:bg-[#3a2428]" onClick={() => action(props.onDelete)}>
        <Trash2 size={14} />
        Delete
      </button>
    </div>
  );
}

type DocumentFindMatch = {
  lineIndex: number;
  start: number;
  end: number;
};

function DocumentFindBar(props: {
  query: string;
  setQuery: (value: string) => void;
  matches: DocumentFindMatch[];
  activeIndex: number;
  setActiveIndex: (value: number) => void;
  onClose: () => void;
}) {
  const count = props.matches.length;

  return (
    <div className="flex h-10 shrink-0 items-center justify-end gap-2 border-b border-[#252a33] bg-[#171a21] px-3">
      <label className="flex h-8 w-full max-w-sm items-center gap-2 rounded bg-[#101216] px-2 ring-1 ring-[#2c3340] focus-within:ring-[#5d7cfa]">
        <Search size={14} className="text-[#6f7785]" />
        <input
          autoFocus
          value={props.query}
          onChange={(event) => props.setQuery(event.target.value)}
          placeholder="Find in file"
          className="min-w-0 flex-1 bg-transparent text-sm text-[#e6eaf1] outline-none placeholder:text-[#6f7785]"
        />
      </label>
      <span className="w-16 text-center text-xs text-[#8b95a5]">{count ? `${props.activeIndex + 1}/${count}` : "0/0"}</span>
      <button
        className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]"
        onClick={() => props.setActiveIndex(count ? (props.activeIndex + count - 1) % count : 0)}
        title="Previous"
      >
        <ChevronDown className="rotate-180" size={15} />
      </button>
      <button
        className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]"
        onClick={() => props.setActiveIndex(count ? (props.activeIndex + 1) % count : 0)}
        title="Next"
      >
        <ChevronDown size={15} />
      </button>
      <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={props.onClose} title="Close find">
        <X size={15} />
      </button>
    </div>
  );
}

function MarkdownCanvas(props: {
  value: string;
  onChange: (value: string) => void;
  fontSize: number;
  findQuery: string;
  activeFindMatch?: DocumentFindMatch;
}) {
  const [activeLine, setActiveLine] = useState(0);
  const lines = props.value.split("\n");

  useEffect(() => {
    if (props.activeFindMatch) {
      setActiveLine(props.activeFindMatch.lineIndex);
    }
  }, [props.activeFindMatch?.lineIndex, props.activeFindMatch?.start]);

  function updateLine(index: number, value: string) {
    const next = [...lines];
    next[index] = value;
    props.onChange(next.join("\n"));
  }

  function splitLine(index: number, before: string, after: string) {
    const next = [...lines];
    next.splice(index, 1, before, after);
    props.onChange(next.join("\n"));
    window.setTimeout(() => setActiveLine(index + 1), 0);
  }

  function mergeWithPrevious(index: number) {
    if (index <= 0) {
      return;
    }
    const next = [...lines];
    const previous = next[index - 1] ?? "";
    next[index - 1] = previous + (next[index] ?? "");
    next.splice(index, 1);
    props.onChange(next.join("\n"));
    window.setTimeout(() => setActiveLine(index - 1), 0);
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto px-5 py-6">
      <div className="mx-auto max-w-4xl">
        {lines.map((line, index) => (
          <MarkdownLine
            key={`${index}-${lines.length}`}
            line={line}
            index={index}
            active={index === activeLine}
            fontSize={props.fontSize}
            findQuery={props.findQuery}
            activeMatch={props.activeFindMatch?.lineIndex === index ? props.activeFindMatch : undefined}
            onActivate={() => setActiveLine(index)}
            onChange={(value) => updateLine(index, value)}
            onSplit={(before, after) => splitLine(index, before, after)}
            onMerge={() => mergeWithPrevious(index)}
          />
        ))}
      </div>
    </div>
  );
}

function MarkdownLine(props: {
  line: string;
  index: number;
  active: boolean;
  fontSize: number;
  findQuery: string;
  activeMatch?: DocumentFindMatch;
  onActivate: () => void;
  onChange: (value: string) => void;
  onSplit: (before: string, after: string) => void;
  onMerge: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (props.active) {
      textareaRef.current?.focus();
    }
  }, [props.active]);

  if (props.active) {
    return (
      <div className="group flex min-h-8 gap-3 rounded px-2 py-1 ring-1 ring-transparent focus-within:bg-[#151922] focus-within:ring-[#2c3340]">
        <span className="w-8 shrink-0 select-none pt-1 text-right font-mono text-xs text-[#4f5968]">{props.index + 1}</span>
        <textarea
          ref={textareaRef}
          value={props.line}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              const target = event.currentTarget;
              props.onSplit(target.value.slice(0, target.selectionStart), target.value.slice(target.selectionEnd));
            }
            if (event.key === "Backspace" && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0) {
              event.preventDefault();
              props.onMerge();
            }
          }}
          className="min-h-7 flex-1 resize-none overflow-hidden bg-transparent font-mono leading-7 text-[#e6eaf1] outline-none"
          style={{ fontSize: props.fontSize }}
          rows={1}
          spellCheck
        />
      </div>
    );
  }

  return (
    <button
      className="flex min-h-8 w-full gap-3 rounded px-2 py-1 text-left hover:bg-[#151922]"
      onClick={props.onActivate}
      onFocus={props.onActivate}
    >
      <span className="w-8 shrink-0 select-none pt-1 text-right font-mono text-xs text-[#3e4653]">{props.index + 1}</span>
      <div className="min-w-0 flex-1 leading-7 text-[#d7dce5]" style={{ fontSize: props.fontSize }}>
        {renderMarkdownLine(props.line, props.findQuery, props.activeMatch)}
      </div>
    </button>
  );
}

function RealtimeBadge(props: {
  participants: RealtimeParticipant[];
  liveEnabled: boolean;
  liveConnected: boolean;
  onToggleLive: () => void;
}) {
  const visibleParticipants = props.participants.slice(0, 4);

  return (
    <div className="flex shrink-0 items-center gap-1">
      <button
        className={cn(
          "inline-flex h-8 items-center gap-2 rounded border border-neutral-200 px-2 text-xs",
          props.liveEnabled && props.liveConnected && "border-neutral-950 bg-neutral-950 text-white",
          props.liveEnabled && !props.liveConnected && "bg-neutral-100",
        )}
        onClick={props.onToggleLive}
        title={props.liveEnabled ? "Disable live collaboration" : "Enable live collaboration"}
      >
        {props.liveEnabled ? <Wifi size={14} /> : <WifiOff size={14} />}
        <span className="hidden sm:inline">{props.liveConnected ? "Live" : props.liveEnabled ? "Connecting" : "Offline"}</span>
      </button>
      {visibleParticipants.length > 0 && (
        <div className="flex -space-x-1 pl-1">
          {visibleParticipants.map((participant) => (
            <span
              key={participant.clientId}
              className="grid size-7 place-items-center rounded-full border border-white text-[10px] font-semibold text-white"
              style={{ backgroundColor: participant.color }}
              title={`${participant.user.login} ${participant.status}`}
            >
              {participant.user.login.slice(0, 2).toUpperCase()}
            </span>
          ))}
          {props.participants.length > visibleParticipants.length && (
            <span className="grid size-7 place-items-center rounded-full border border-white bg-neutral-400 text-[10px] font-semibold text-white">
              +{props.participants.length - visibleParticipants.length}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function DraftBadge(props: {
  status: string;
  dirty: boolean;
  hasServerDraft: boolean;
  onPublish: () => void;
  onDiscard: () => void;
}) {
  const hasDraft = props.dirty || props.hasServerDraft;

  return (
    <div className="hidden min-w-0 items-center gap-1 md:flex">
      <span
        className={cn(
          "max-w-36 truncate rounded border border-neutral-200 px-2 py-1 text-xs text-neutral-500",
          hasDraft && "border-neutral-300 bg-neutral-50 text-neutral-700",
        )}
        title={props.status}
      >
        {props.status}
      </span>
      {hasDraft && (
        <>
          <button
            className="inline-flex h-8 items-center gap-1 rounded border border-neutral-200 px-2 text-xs hover:bg-neutral-100"
            onClick={props.onPublish}
            title="Publish draft"
          >
            <Upload size={13} />
            Publish
          </button>
          <button
            className="grid size-8 place-items-center rounded border border-neutral-200 hover:bg-neutral-100"
            onClick={props.onDiscard}
            title="Use published content"
          >
            <RotateCcw size={13} />
          </button>
        </>
      )}
    </div>
  );
}

function DocumentTools(props: {
  document: DocumentDetail;
  onExport: (format: ExportFormat) => void;
  onShare: () => void;
  onRollback: (version: number) => void;
  onUpdateMetadata: (input: { title: string; description: string | null; tags: string[] }) => void;
  onUploadAttachment: (file: File) => void;
  onDownloadAttachment: (attachment: Attachment) => void;
  onDeleteAttachment: (attachment: Attachment) => void;
  shareUrl: string | null;
  permissions: PermissionEntry[];
  permissionsError: string | null;
  onAddPermission: (input: { role: NonNullable<PermissionEntry["role"]>; action: PermissionAction; allow: boolean }) => void;
  onDeletePermission: (permission: PermissionEntry) => void;
}) {
  const [title, setTitle] = useState(props.document.title);
  const [description, setDescription] = useState(props.document.description ?? "");
  const [tags, setTags] = useState(props.document.tags.join(", "));
  const [open, setOpen] = useState(true);
  const [permissionRole, setPermissionRole] = useState<NonNullable<PermissionEntry["role"]>>("USER");
  const [permissionAction, setPermissionAction] = useState<PermissionAction>("VIEW");
  const [permissionAllow, setPermissionAllow] = useState(true);
  const attachments = props.document.attachments ?? [];

  useEffect(() => {
    setTitle(props.document.title);
    setDescription(props.document.description ?? "");
    setTags(props.document.tags.join(", "));
  }, [props.document.id, props.document.title, props.document.description, props.document.tags.join(",")]);

  function saveDetails() {
    props.onUpdateMetadata({
      title: title.trim() || props.document.title,
      description: description.trim() || null,
      tags: tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    });
  }

  return (
    <section className="min-w-0 rounded border border-neutral-200 bg-neutral-50">
      <button
        className="flex h-11 w-full items-center justify-between gap-3 px-3 text-left"
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0 truncate text-sm font-semibold">File data</span>
        <ChevronDown className={cn("shrink-0 transition-transform duration-150", !open && "-rotate-90")} size={16} />
      </button>
      {open && (
        <div className="grid gap-4 border-t border-neutral-200 p-3 lg:grid-cols-2 xl:grid-cols-4">
          <div className="min-w-0">
          <h2 className="text-sm font-semibold">Details</h2>
          <div className="mt-2 grid gap-2">
            <label className="grid gap-1 text-xs font-medium text-neutral-600">
              Title
              <input
                className="h-9 rounded border border-neutral-200 bg-white px-2 text-sm font-normal text-neutral-950"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-neutral-600">
              Description
              <textarea
                className="min-h-16 resize-none rounded border border-neutral-200 bg-white px-2 py-2 text-sm font-normal text-neutral-950"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-neutral-600">
              Tags
              <input
                className="h-9 rounded border border-neutral-200 bg-white px-2 text-sm font-normal text-neutral-950"
                value={tags}
                onChange={(event) => setTags(event.target.value)}
              />
            </label>
            <button className="inline-flex h-9 items-center justify-center gap-2 rounded bg-neutral-950 px-3 text-sm font-medium text-white" onClick={saveDetails}>
              <Save size={15} />
              Save details
            </button>
          </div>
        </div>

        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Share</h2>
          <button
            className="mt-2 inline-flex h-9 w-full items-center justify-center gap-2 rounded border border-neutral-200 bg-white px-3 text-sm hover:bg-neutral-100"
            onClick={props.onShare}
          >
            <Copy size={15} />
            Copy link
          </button>
          {props.shareUrl && <div className="mt-2 truncate text-xs text-neutral-500">{props.shareUrl}</div>}
        </div>

        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Access</h2>
          <div className="mt-2 grid grid-cols-[1fr_1fr_auto] gap-1">
            <select
              className="h-8 min-w-0 rounded border border-neutral-200 bg-white px-2 text-xs"
              value={permissionRole}
              onChange={(event) => setPermissionRole(event.target.value as NonNullable<PermissionEntry["role"]>)}
            >
              {permissionRoles.map((role) => (
                <option key={role} value={role}>
                  {role.toLowerCase()}
                </option>
              ))}
            </select>
            <select
              className="h-8 min-w-0 rounded border border-neutral-200 bg-white px-2 text-xs"
              value={permissionAction}
              onChange={(event) => setPermissionAction(event.target.value as PermissionAction)}
            >
              {permissionActions.map((action) => (
                <option key={action} value={action}>
                  {action.toLowerCase()}
                </option>
              ))}
            </select>
            <button
              className={cn(
                "grid size-8 place-items-center rounded border border-neutral-200 bg-white text-xs hover:bg-neutral-100",
                permissionAllow && "bg-neutral-950 text-white hover:bg-neutral-900",
              )}
              onClick={() => setPermissionAllow(!permissionAllow)}
              title={permissionAllow ? "Allow" : "Deny"}
            >
              <Shield size={14} />
            </button>
          </div>
          <button
            className="mt-1 inline-flex h-8 w-full items-center justify-center gap-2 rounded border border-neutral-200 bg-white px-2 text-xs hover:bg-neutral-100"
            onClick={() => props.onAddPermission({ role: permissionRole, action: permissionAction, allow: permissionAllow })}
          >
            <Users size={14} />
            Add rule
          </button>
          {props.permissionsError && <div className="mt-2 text-xs text-neutral-500">{props.permissionsError}</div>}
          <div className="mt-2 grid max-h-36 gap-1 overflow-auto">
            {props.permissions.length === 0 && !props.permissionsError && <div className="text-sm text-neutral-500">No rules</div>}
            {props.permissions.map((permission) => (
              <div key={permission.id} className="flex min-w-0 items-center gap-2 rounded border border-neutral-200 bg-white px-2 py-1.5">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    permission.allow ? "bg-neutral-950" : "bg-neutral-300",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium">{permission.role?.toLowerCase() ?? permission.userId}</div>
                  <div className="truncate text-xs text-neutral-500">{permission.action.toLowerCase()}</div>
                </div>
                <button
                  className="grid size-7 shrink-0 place-items-center rounded border border-neutral-200 hover:bg-neutral-100"
                  onClick={() => props.onDeletePermission(permission)}
                  title="Delete rule"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Attachments</h2>
          <label className="mt-2 inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded border border-neutral-200 bg-white px-3 text-sm hover:bg-neutral-100">
            <Upload size={15} />
            Upload
            <input
              className="sr-only"
              type="file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  props.onUploadAttachment(file);
                  event.currentTarget.value = "";
                }
              }}
            />
          </label>
          <div className="mt-2 grid gap-1">
            {attachments.length === 0 && <div className="text-sm text-neutral-500">No attachments</div>}
            {attachments.map((attachment) => (
              <div key={attachment.id} className="flex min-w-0 items-center gap-2 rounded border border-neutral-200 bg-white px-2 py-2">
                <Paperclip className="shrink-0 text-neutral-500" size={15} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{attachment.filename}</div>
                  <div className="truncate text-xs text-neutral-500">{formatBytes(attachment.sizeBytes)}</div>
                </div>
                <button
                  className="grid size-8 shrink-0 place-items-center rounded border border-neutral-200 hover:bg-neutral-100"
                  onClick={() => props.onDownloadAttachment(attachment)}
                  title={`Download ${attachment.filename}`}
                >
                  <Download size={14} />
                </button>
                <button
                  className="grid size-8 shrink-0 place-items-center rounded border border-neutral-200 hover:bg-neutral-100"
                  onClick={() => props.onDeleteAttachment(attachment)}
                  title={`Delete ${attachment.filename}`}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="min-w-0 lg:col-span-2 xl:col-span-4">
          <h2 className="text-sm font-semibold">Versions</h2>
          <div className="mt-2 grid gap-1 md:grid-cols-2 xl:grid-cols-4">
            {props.document.versions.length === 0 && <div className="text-sm text-neutral-500">No versions</div>}
            {props.document.versions.map((version) => (
              <div key={version.id} className="flex min-w-0 items-center gap-2 rounded border border-neutral-200 bg-white px-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">v{version.version}</div>
                  <div className="truncate text-xs text-neutral-500">{formatDate(version.createdAt)}</div>
                </div>
                <button
                  className="grid size-8 shrink-0 place-items-center rounded border border-neutral-200 hover:bg-neutral-100"
                  onClick={() => props.onRollback(version.version)}
                  title={`Restore version ${version.version}`}
                >
                  <RotateCcw size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
        </div>
      )}
    </section>
  );
}

function FilePropertiesDialog(props: {
  view: Exclude<FilePropertiesState, null>;
  document: DocumentDetail;
  permissions: PermissionEntry[];
  attachments: Attachment[];
  onClose: () => void;
  onRollback: (version: number) => void;
}) {
  const title =
    props.view === "versions" ? "Version History" : props.view === "settings" ? "File Settings" : "File Properties";

  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/55 px-4">
      <div className="max-h-[86vh] w-full max-w-2xl overflow-hidden rounded border border-[#2c3340] bg-[#171a21] text-[#d7dce5] shadow-2xl">
        <div className="flex h-12 items-center justify-between border-b border-[#2c3340] px-4">
          <h2 className="truncate text-sm font-semibold">{title}</h2>
          <button className="grid size-8 place-items-center rounded text-[#9aa4b2] hover:bg-[#252a33]" onClick={props.onClose} title="Close">
            <X size={16} />
          </button>
        </div>
        <div className="max-h-[calc(86vh-48px)] overflow-auto p-4">
          {props.view === "properties" && (
            <div className="grid gap-3 text-sm">
              <PropertyRow label="Title" value={props.document.title} />
              <PropertyRow label="Slug" value={props.document.slug} />
              <PropertyRow label="Description" value={props.document.description ?? "None"} />
              <PropertyRow label="Tags" value={props.document.tags.length ? props.document.tags.join(", ") : "None"} />
              <PropertyRow label="Attachments" value={String(props.attachments.length)} />
              <PropertyRow label="Rules" value={String(props.permissions.length)} />
              <PropertyRow label="Updated" value={formatDate(props.document.updatedAt)} />
            </div>
          )}
          {props.view === "settings" && (
            <div className="grid gap-3 text-sm">
              <div className="rounded border border-[#2c3340] p-3">
                <div className="font-medium">File actions live in the top-right menu.</div>
                <div className="mt-1 text-[#8b95a5]">Rename, duplicate and richer per-file settings will be wired here next.</div>
              </div>
              <div className="rounded border border-[#2c3340] p-3">
                <div className="font-medium">Current document id</div>
                <div className="mt-1 break-all font-mono text-xs text-[#8b95a5]">{props.document.id}</div>
              </div>
            </div>
          )}
          {props.view === "versions" && (
            <div className="grid gap-2">
              {props.document.versions.length === 0 && <div className="text-sm text-[#8b95a5]">No versions</div>}
              {props.document.versions.map((version) => (
                <div key={version.id} className="flex items-center gap-3 rounded border border-[#2c3340] px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">Version {version.version}</div>
                    <div className="text-xs text-[#8b95a5]">{version.source} - {formatDate(version.createdAt)}</div>
                  </div>
                  <button
                    className="inline-flex h-8 items-center gap-2 rounded px-2 text-xs text-[#cbd3df] hover:bg-[#252a33]"
                    onClick={() => props.onRollback(version.version)}
                  >
                    <RotateCcw size={14} />
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PropertyRow(props: { label: string; value: string }) {
  return (
    <div className="grid gap-1 rounded border border-[#2c3340] px-3 py-2">
      <div className="text-xs uppercase tracking-wide text-[#6f7785]">{props.label}</div>
      <div className="break-words text-[#d7dce5]">{props.value}</div>
    </div>
  );
}

function SettingsDialog(props: {
  session: Session;
  preferences: UserPreferences;
  policy: PreferencesPolicy | null;
  onClose: () => void;
  onSavePreferences: (preferences: UserPreferences) => void;
}) {
  const [tab, setTab] = useState<"profile" | "admin">("profile");
  const [localPreferences, setLocalPreferences] = useState<UserPreferences>(props.preferences);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [securitySettings, setSecuritySettings] = useState<SecuritySettings>({
    requireTwoFactorForAdmins: false,
    requireEmailVerification: true,
    maxUploadMb: 100,
    maxExportMb: 500,
  });
  const [status, setStatus] = useState("Ready");
  const [error, setError] = useState<string | null>(null);
  const isSuperadmin = props.session.user.role === "SUPERADMIN";

  useEffect(() => {
    setLocalPreferences(props.preferences);
  }, [props.preferences]);

  useEffect(() => {
    if (tab === "admin" && isSuperadmin) {
      void loadAdminData();
    }
  }, [tab, isSuperadmin]);

  async function loadAdminData() {
    try {
      setStatus("Loading");
      setError(null);
      const [usersResponse, auditResponse, trashResponse, retentionResponse, securityResponse] = await Promise.all([
        apiRequest<{ users: AdminUser[] }>("/admin/users", { token: props.session.accessToken }),
        apiRequest<{ logs: AuditLog[] }>("/admin/audit-logs?limit=12", { token: props.session.accessToken }),
        apiRequest<{ items: TrashItem[] }>("/admin/trash", { token: props.session.accessToken }),
        apiRequest<{ days: number }>("/admin/settings/archive-retention", { token: props.session.accessToken }),
        apiRequest<{ settings: SecuritySettings }>("/admin/settings/security", { token: props.session.accessToken }),
      ]);
      setAdminUsers(usersResponse.users);
      setAuditLogs(auditResponse.logs);
      setTrashItems(trashResponse.items);
      setRetentionDays(Number(retentionResponse.days));
      setSecuritySettings(securityResponse.settings);
      setStatus("Ready");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not load admin data");
    }
  }

  async function updateAdminUser(user: AdminUser, patch: { role?: AdminUser["role"]; disabled?: boolean }) {
    try {
      setStatus("Saving");
      setError(null);
      const response = await apiRequest<{ user: AdminUser }>(`/admin/users/${user.id}`, {
        method: "PATCH",
        token: props.session.accessToken,
        body: JSON.stringify(patch),
      });
      setAdminUsers((users) => users.map((item) => (item.id === response.user.id ? response.user : item)));
      setStatus("Saved");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not update user");
    }
  }

  async function saveRetention() {
    try {
      setStatus("Saving");
      setError(null);
      const response = await apiRequest<{ days: number }>("/admin/settings/archive-retention", {
        method: "PUT",
        token: props.session.accessToken,
        body: JSON.stringify({ days: retentionDays }),
      });
      setRetentionDays(response.days);
      setStatus("Saved");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not save retention");
    }
  }

  async function saveSecurity() {
    try {
      setStatus("Saving");
      setError(null);
      const response = await apiRequest<{ settings: SecuritySettings }>("/admin/settings/security", {
        method: "PUT",
        token: props.session.accessToken,
        body: JSON.stringify(securitySettings),
      });
      setSecuritySettings(response.settings);
      setStatus("Saved");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not save security policy");
    }
  }

  async function restoreTrashItem(item: TrashItem) {
    try {
      setStatus("Restoring");
      setError(null);
      await apiRequest<{ ok: true }>(`/admin/trash/${item.id}/restore`, {
        method: "POST",
        token: props.session.accessToken,
      });
      setTrashItems((items) => items.filter((current) => current.id !== item.id));
      setStatus("Restored");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not restore item");
    }
  }

  async function purgeExpiredTrash() {
    try {
      setStatus("Purging");
      setError(null);
      await apiRequest<{ ok: true }>("/admin/trash/purge-expired", {
        method: "POST",
        token: props.session.accessToken,
      });
      await loadAdminData();
      setStatus("Purged");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not purge trash");
    }
  }

  async function reindexSearch() {
    try {
      setStatus("Reindexing");
      setError(null);
      await apiRequest<{ ok: true }>("/admin/search/reindex", {
        method: "POST",
        token: props.session.accessToken,
      });
      setStatus("Reindexed");
    } catch (error) {
      setStatus("Error");
      setError(error instanceof Error ? error.message : "Could not rebuild search");
    }
  }

  const policy = props.policy;

  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/40 px-4 py-5">
      <div className="flex max-h-full w-full max-w-5xl flex-col rounded border border-neutral-200 bg-white shadow-lg">
        <div className="flex min-h-14 items-center justify-between gap-3 border-b border-neutral-200 px-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">Settings</h2>
            <div className="text-xs text-neutral-500">{status}</div>
          </div>
          <button className="grid size-8 shrink-0 place-items-center rounded border border-neutral-200" onClick={props.onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="border-b border-neutral-200 px-4 py-2">
          <div className="inline-grid grid-cols-2 rounded border border-neutral-200 bg-neutral-50 p-0.5 text-sm">
            <button className={cn("rounded px-3 py-1", tab === "profile" && "bg-white shadow-sm")} onClick={() => setTab("profile")}>
              Profile
            </button>
            <button
              className={cn("rounded px-3 py-1 disabled:opacity-50", tab === "admin" && "bg-white shadow-sm")}
              onClick={() => setTab("admin")}
              disabled={!isSuperadmin}
            >
              Admin
            </button>
          </div>
        </div>

        {error && <div className="border-b border-neutral-200 px-4 py-2 text-sm text-neutral-700">{error}</div>}

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {tab === "profile" && (
            <div className="grid gap-4 md:grid-cols-3">
              <label className="grid gap-1 text-sm font-medium">
                Theme
                <select
                  className="h-10 rounded border border-neutral-200 px-2 font-normal"
                  value={localPreferences.theme}
                  onChange={(event) =>
                    setLocalPreferences((current) => ({ ...current, theme: event.target.value as UserPreferences["theme"] }))
                  }
                >
                  {(policy?.allowedThemes ?? ["system", "light", "dark"]).map((theme) => (
                    <option key={theme} value={theme}>
                      {theme}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-medium">
                Density
                <select
                  className="h-10 rounded border border-neutral-200 px-2 font-normal"
                  value={localPreferences.density}
                  onChange={(event) =>
                    setLocalPreferences((current) => ({ ...current, density: event.target.value as UserPreferences["density"] }))
                  }
                >
                  {(policy?.allowedDensities ?? ["compact", "comfortable", "spacious"]).map((density) => (
                    <option key={density} value={density}>
                      {density}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-medium">
                Editor font size
                <input
                  className="h-10 rounded border border-neutral-200 px-2 font-normal"
                  type="number"
                  min={policy?.editorFontSizeMin ?? 10}
                  max={policy?.editorFontSizeMax ?? 40}
                  value={localPreferences.editorFontSize}
                  onChange={(event) =>
                    setLocalPreferences((current) => ({ ...current, editorFontSize: Number(event.target.value) }))
                  }
                />
              </label>
              <div className="md:col-span-3">
                <button
                  className="inline-flex h-10 items-center gap-2 rounded bg-neutral-950 px-4 text-sm font-medium text-white"
                  onClick={() => props.onSavePreferences(localPreferences)}
                >
                  <Save size={16} />
                  Save preferences
                </button>
              </div>
            </div>
          )}

          {tab === "admin" && isSuperadmin && (
            <div className="grid gap-5">
              <section>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold">Users</h3>
                  <button className="h-8 rounded border border-neutral-200 px-3 text-sm" onClick={() => void loadAdminData()}>
                    Refresh
                  </button>
                </div>
                <div className="overflow-auto rounded border border-neutral-200">
                  <table className="w-full min-w-[720px] border-collapse text-sm">
                    <thead className="bg-neutral-50 text-left text-xs uppercase text-neutral-500">
                      <tr>
                        <th className="px-3 py-2">User</th>
                        <th className="px-3 py-2">Role</th>
                        <th className="px-3 py-2">2FA</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminUsers.map((user) => (
                        <tr key={user.id} className="border-t border-neutral-200">
                          <td className="px-3 py-2">
                            <div className="font-medium">{user.displayName}</div>
                            <div className="text-xs text-neutral-500">{user.email}</div>
                          </td>
                          <td className="px-3 py-2">
                            <select
                              className="h-8 rounded border border-neutral-200 px-2"
                              value={user.role}
                              onChange={(event) => void updateAdminUser(user, { role: event.target.value as AdminUser["role"] })}
                            >
                              <option value="SUPERADMIN">SUPERADMIN</option>
                              <option value="ADMIN">ADMIN</option>
                              <option value="USER">USER</option>
                            </select>
                          </td>
                          <td className="px-3 py-2">{user.twoFactorEnabled ? "On" : "Off"}</td>
                          <td className="px-3 py-2">{user.disabledAt ? "Disabled" : "Active"}</td>
                          <td className="px-3 py-2">
                            <button
                              className="h-8 rounded border border-neutral-200 px-3"
                              onClick={() => void updateAdminUser(user, { disabled: !user.disabledAt })}
                            >
                              {user.disabledAt ? "Enable" : "Disable"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="grid gap-4 md:grid-cols-2">
                <div className="rounded border border-neutral-200 p-3">
                  <h3 className="text-sm font-semibold">Archive</h3>
                  <label className="mt-2 grid gap-1 text-sm">
                    Retention days
                    <input
                      className="h-9 rounded border border-neutral-200 px-2"
                      type="number"
                      min={1}
                      max={3650}
                      value={retentionDays}
                      onChange={(event) => setRetentionDays(Number(event.target.value))}
                    />
                  </label>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button className="h-9 rounded bg-neutral-950 px-3 text-sm font-medium text-white" onClick={() => void saveRetention()}>
                      Save
                    </button>
                    <button className="h-9 rounded border border-neutral-200 px-3 text-sm" onClick={() => void purgeExpiredTrash()}>
                      Purge expired
                    </button>
                  </div>
                </div>

                <div className="rounded border border-neutral-200 p-3">
                  <h3 className="text-sm font-semibold">Security</h3>
                  <label className="mt-2 flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={securitySettings.requireTwoFactorForAdmins}
                      onChange={(event) =>
                        setSecuritySettings((current) => ({ ...current, requireTwoFactorForAdmins: event.target.checked }))
                      }
                    />
                    Require 2FA for admins
                  </label>
                  <label className="mt-2 flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={securitySettings.requireEmailVerification}
                      onChange={(event) =>
                        setSecuritySettings((current) => ({ ...current, requireEmailVerification: event.target.checked }))
                      }
                    />
                    Require email verification
                  </label>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <label className="grid gap-1 text-sm">
                      Upload MB
                      <input
                        className="h-9 rounded border border-neutral-200 px-2"
                        type="number"
                        value={securitySettings.maxUploadMb}
                        onChange={(event) => setSecuritySettings((current) => ({ ...current, maxUploadMb: Number(event.target.value) }))}
                      />
                    </label>
                    <label className="grid gap-1 text-sm">
                      Export MB
                      <input
                        className="h-9 rounded border border-neutral-200 px-2"
                        type="number"
                        value={securitySettings.maxExportMb}
                        onChange={(event) => setSecuritySettings((current) => ({ ...current, maxExportMb: Number(event.target.value) }))}
                      />
                    </label>
                  </div>
                  <button className="mt-3 h-9 rounded bg-neutral-950 px-3 text-sm font-medium text-white" onClick={() => void saveSecurity()}>
                    Save security
                  </button>
                </div>
              </section>

              <section className="grid gap-4 md:grid-cols-2">
                <div className="rounded border border-neutral-200 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-sm font-semibold">Trash</h3>
                    <span className="text-xs text-neutral-500">{trashItems.length}</span>
                  </div>
                  <div className="grid max-h-64 gap-2 overflow-auto">
                    {trashItems.length === 0 && <div className="text-sm text-neutral-500">Empty</div>}
                    {trashItems.map((item) => (
                      <div key={item.id} className="flex items-center gap-2 rounded border border-neutral-200 px-2 py-2 text-sm">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{item.itemType}</div>
                          <div className="truncate text-xs text-neutral-500">{formatDate(item.deletedAt)}</div>
                        </div>
                        <button className="grid size-8 place-items-center rounded border border-neutral-200" onClick={() => void restoreTrashItem(item)} title="Restore">
                          <RotateCcw size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded border border-neutral-200 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-sm font-semibold">Audit log</h3>
                    <button className="h-8 rounded border border-neutral-200 px-3 text-sm" onClick={() => void reindexSearch()}>
                      Reindex search
                    </button>
                  </div>
                  <div className="grid max-h-64 gap-2 overflow-auto">
                    {auditLogs.map((log) => (
                      <div key={log.id} className="rounded border border-neutral-200 px-2 py-2 text-sm">
                        <div className="truncate font-medium">{log.action}</div>
                        <div className="truncate text-xs text-neutral-500">{formatDate(log.createdAt)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function CreateItemDialog(props: {
  type: "folder" | "document";
  parentFolderName: string | null;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(props.type === "folder" ? "New folder" : "New document");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const label = props.type === "folder" ? "Folder name" : "Document title";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setLocalError("Name is required");
      return;
    }

    try {
      setSubmitting(true);
      setLocalError(null);
      await props.onSubmit(trimmedName);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Create failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/40 px-4">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-sm rounded border border-neutral-200 bg-white p-4 shadow-lg">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{props.type === "folder" ? "New folder" : "New document"}</h2>
            {props.parentFolderName && <div className="truncate text-xs text-neutral-500">{props.parentFolderName}</div>}
          </div>
          <button type="button" onClick={props.onClose} className="grid size-8 shrink-0 place-items-center rounded border border-neutral-200" title="Close">
            <X size={16} />
          </button>
        </div>

        <label className="grid gap-1 text-sm">
          <span className="font-medium">{label}</span>
          <input
            autoFocus
            className="h-10 rounded border border-neutral-300 px-3"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {localError && <div className="mt-3 rounded border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm">{localError}</div>}
        <button className="mt-4 h-10 w-full rounded bg-neutral-950 px-4 text-sm font-medium text-white disabled:opacity-60" disabled={submitting}>
          {submitting ? "Creating" : "Create"}
        </button>
      </form>
    </div>
  );
}

function ConfirmDialog(props: {
  title: string;
  body: string;
  confirmLabel: string;
  pendingLabel?: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function confirm() {
    try {
      setSubmitting(true);
      setLocalError(null);
      await props.onConfirm();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Action failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-black/40 px-4">
      <div className="w-full max-w-sm rounded border border-neutral-200 bg-white p-4 shadow-lg">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="min-w-0 truncate text-base font-semibold">{props.title}</h2>
          <button type="button" onClick={props.onClose} className="grid size-8 shrink-0 place-items-center rounded border border-neutral-200" title="Close">
            <X size={16} />
          </button>
        </div>
        <p className="text-sm leading-6 text-neutral-600">{props.body}</p>
        {localError && <div className="mt-3 rounded border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm">{localError}</div>}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button className="h-10 rounded border border-neutral-200 px-4 text-sm font-medium" onClick={props.onClose} disabled={submitting}>
            Cancel
          </button>
          <button className="h-10 rounded bg-neutral-950 px-4 text-sm font-medium text-white disabled:opacity-60" onClick={() => void confirm()} disabled={submitting}>
            {submitting ? (props.pendingLabel ?? "Working") : props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function filterDocuments(documents: DocumentListItem[], query: string) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return documents;
  }

  return documents.filter((document) => document.title.toLowerCase().includes(normalized));
}

function collectFolderIds(folders: Folder[], folderId: string) {
  const ids = [folderId];
  for (const child of folders.filter((folder) => folder.parentFolderId === folderId)) {
    ids.push(...collectFolderIds(folders, child.id));
  }
  return ids;
}

function uniqueSlug(value: string, existingSlugs: string[]) {
  const base = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || `item-${Date.now().toString(36)}`;

  const used = new Set(existingSlugs);
  if (!used.has(base)) {
    return base;
  }

  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }

  return `${base}-${Date.now().toString(36)}`;
}

function findDocumentMatches(content: string, query: string): DocumentFindMatch[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return [];
  }

  const matches: DocumentFindMatch[] = [];
  content.split("\n").forEach((line, lineIndex) => {
    const lowerLine = line.toLowerCase();
    let start = lowerLine.indexOf(normalizedQuery);
    while (start >= 0) {
      matches.push({ lineIndex, start, end: start + normalizedQuery.length });
      start = lowerLine.indexOf(normalizedQuery, start + Math.max(normalizedQuery.length, 1));
    }
  });
  return matches;
}

function renderMarkdownLine(line: string, findQuery: string, activeMatch?: DocumentFindMatch) {
  if (!line.trim()) {
    return <span className="text-[#4f5968]">&nbsp;</span>;
  }

  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    const level = heading[1]!.length;
    return (
      <span className={cn("font-semibold text-[#eef2f8]", level <= 2 ? "text-xl" : "text-base")}>
        {highlightInlineMarkdown(heading[2]!, findQuery, activeMatch)}
      </span>
    );
  }

  const quote = /^>\s?(.*)$/.exec(line);
  if (quote) {
    return <span className="border-l-2 border-[#5d7cfa] pl-3 text-[#aeb8c8]">{highlightInlineMarkdown(quote[1]!, findQuery, activeMatch)}</span>;
  }

  const task = /^-\s+\[( |x)\]\s+(.*)$/i.exec(line);
  if (task) {
    return (
      <span>
        <input className="mr-2 align-middle" type="checkbox" checked={task[1]?.toLowerCase() === "x"} readOnly />
        {highlightInlineMarkdown(task[2]!, findQuery, activeMatch)}
      </span>
    );
  }

  const listItem = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line);
  if (listItem) {
    return (
      <span>
        <span className="mr-2 text-[#7f8aa0]">{listItem[2]}</span>
        {highlightInlineMarkdown(listItem[3]!, findQuery, activeMatch)}
      </span>
    );
  }

  return highlightInlineMarkdown(line, findQuery, activeMatch);
}

function highlightInlineMarkdown(value: string, findQuery: string, activeMatch?: DocumentFindMatch) {
  const nodes = inlineMarkdownNodes(value);
  const query = findQuery.trim().toLowerCase();
  if (!query) {
    return nodes;
  }

  const highlighted: ReactNode[] = [];
  let plainOffset = 0;
  for (const node of nodes) {
    if (typeof node !== "string") {
      highlighted.push(node);
      continue;
    }
    const lower = node.toLowerCase();
    let cursor = 0;
    let index = lower.indexOf(query);
    while (index >= 0) {
      if (index > cursor) {
        highlighted.push(node.slice(cursor, index));
      }
      const start = plainOffset + index;
      const isActive = activeMatch && start === activeMatch.start;
      highlighted.push(
        <mark key={`${plainOffset}-${index}`} className={cn("rounded bg-[#5d7cfa66] px-0.5 text-[#f4f7ff]", isActive && "bg-[#ffcc66] text-[#101216]")}>
          {node.slice(index, index + query.length)}
        </mark>,
      );
      cursor = index + query.length;
      index = lower.indexOf(query, cursor);
    }
    if (cursor < node.length) {
      highlighted.push(node.slice(cursor));
    }
    plainOffset += node.length;
  }
  return highlighted;
}

function inlineMarkdownNodes(value: string) {
  const parts: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      parts.push(value.slice(cursor, index));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      parts.push(<code key={index} className="rounded bg-[#252a33] px-1 font-mono text-[#f7c67a]">{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      parts.push(<strong key={index}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*")) {
      parts.push(<em key={index}>{token.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      parts.push(<span key={index} className="text-[#8ab4ff] underline decoration-[#4f6fb5]">{link?.[1] ?? token}</span>);
    }
    cursor = index + token.length;
  }
  if (cursor < value.length) {
    parts.push(value.slice(cursor));
  }
  return parts.length ? parts : [value];
}

function documentHtml(content: string) {
  return content
    .split("\n")
    .map((line) => {
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        const level = heading[1]!.length;
        return `<h${level}>${escapeHtml(heading[2]!)}</h${level}>`;
      }
      if (!line.trim()) {
        return "";
      }
      return `<p>${escapeHtml(line)}</p>`;
    })
    .join("\n");
}

function downloadTextFile(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function filenameFromDisposition(disposition: string | null) {
  if (!disposition) {
    return null;
  }

  const match = /filename="([^"]+)"/.exec(disposition);
  return match?.[1] ?? null;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatBytes(value: number) {
  if (value < 1024) {
    return `${value} B`;
  }

  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }

  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function shareTokenFromLocation() {
  const match = window.location.pathname.match(/^\/share\/([^/]+)$/);
  return match?.[1] ?? null;
}
