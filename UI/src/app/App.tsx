import { useState, useMemo, useEffect, useRef } from "react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";

import { DocumentCard, type Document } from "@/app/components/document-card";
import { GroupedDocuments } from "@/app/components/grouped-documents";
import { CompactProjectView } from "@/app/components/compact-project-view";
import {
  SearchFilters,
  type FilterState,
} from "@/app/components/search-filters";
import { UploadZone } from "@/app/components/upload-zone";
import { WorkflowEditor } from "@/app/components/workflow-editor";
import { BulkActionBar } from "@/app/components/bulk-action-bar";
import { VersionHistoryModal } from "@/app/components/version-history-modal";
import { ProfileDialog } from "@/app/components/profile-dialog";
import { TagEditorDialog } from "@/app/components/tag-editor-dialog";
import { PDFAnnotationModal } from "@/app/components/pdf-annotation-modal";
import {
  UpcomingDuePaymentsPanel,
  type DuePayment,
} from "@/app/components/upcoming-due-payments-panel";

import {
  SelectionProvider,
  useSelection,
} from "@/app/selection/selection-context";

//business license tracking
import LicensingPage from "@/app/components/licensing/licensing-page";

//correction queue for AI training
import CorrectionQueuePage from "@/app/components/correction-queue-page";

import { Button } from "@/app/components/ui/button";
import {
  Drawer,
  DrawerContent,
} from "@/app/components/ui/drawer";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/app/components/ui/tabs";
import { Toaster } from "@/app/components/ui/sonner";

import {
  FileText,
  Upload as UploadIcon,
  Layers,
  Bookmark,
  AlignJustify,
  Moon,
  Sun,
  CheckCircle2,
  AlertTriangle,
  Shield,
  UserCircle2,
  SlidersHorizontal,
  BadgeCheck,
  ClipboardCheck,
  ExternalLink,
} from "lucide-react";

import { toast } from "sonner";
import {
  addDocumentVersionTags,
  bulkDownloadDocuments,
  cancelDocumentProcessing,
  createTagPool,
  createDocumentType,
  deleteTagPool,
  deleteDocumentType,
  deleteDocument,
  getDocument,
  listDocuments,
  listUpcomingDuePayments,
  updatePaymentStatus,
  reprocessDocument,
  listTagPool,
  listTagCatalog,
  moveDocumentProject,
  removeDocumentVersionTags,
  replaceDocumentVersionTags,
  setDocumentTypeTag,
  updateDocumentDueDate,
  updateDocumentWorkflow,
  updateDocumentWorkspace,
  startManualCorrection,
  uploadDocument,
  type TagCatalogItem,
} from "@/lib/dms";
import { API_BASE_URL, apiFetch } from "@/lib/api";
import { getMyAccess } from "@/lib/rbac";
import { formatBytes } from "@/lib/format";
import { normalizeWorkflowStatus } from "@/lib/dms";
import { formatDisplayTerm, tagsForDisplay } from "@/lib/tag-display";
import { openLoadingPreviewWindow } from "@/lib/preview";
import { getCurrentUserProfile, updateCurrentUserProfile } from "@/lib/profile";
import { isOfficeFilename, isPdfFilename } from "@/lib/file-types";
import { saveResponseAsFile } from "@/lib/file-transfer";
import {
  applyUiThemeClass,
  persistUiPreferences,
  readUiPreferences,
} from "@/lib/ui-preferences";
import RolesPage from "@/admin/roles-page";

type GroupField = "project" | "vendor" | "documentType";

/**
 * Maps backend document → UI Document
 */
function getProjectFromTags(tags: string[] | undefined): string {
  const projectTag = (tags ?? []).find((tag) =>
    tag.toLowerCase().startsWith("project:"),
  );
  if (!projectTag) return "unassigned";

  const raw = projectTag.slice("project:".length).trim();
  if (!raw || raw === "unassigned") return "unassigned";

  return raw
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function toLocalDateOnly(value?: string | null): string {
  if (!value) return "";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  const year = dt.getFullYear();
  const month = String(dt.getMonth() + 1).padStart(2, "0");
  const day = String(dt.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function mapApiDocument(doc: any): Document {
  const extension = (doc.filename?.split(".").pop() ?? "file").toLowerCase();
  const tags = tagsForDisplay(doc.tags ?? []);
  const vendorTag = tags.find((tag: string) => tag.startsWith("vendor:"));
  const legacyCompanyTag = tags.find((tag: string) => tag.startsWith("company:"));
  const vendorFromTag = (vendorTag ?? legacyCompanyTag)?.split(":", 2)[1]?.replace(/_/g, " ") ?? null;
  return {
    id: doc.id,
    name: doc.filename,
    type: extension,
    size: formatBytes(doc.size_bytes ?? null),
    sizeBytes: doc.size_bytes ?? null,
    author: doc.author ?? "System",
    date: toLocalDateOnly(doc.created_at),
    tags,
    workflow: normalizeWorkflowStatus(doc.status),
    project: getProjectFromTags(tags),
    documentType: doc.document_type ?? "Document",
    documentTypeTagId: doc.document_type_tag_id ?? null,
    vendor: doc.vendor ?? vendorFromTag,
    projectNumber: doc.project_number,
    currentVersionId: doc.current_version_id,
    currentVersionNumber: doc.current_version_number ?? 1,
    versionCount: doc.version_count ?? 1,
    dueDate: doc.due_date ?? null,
    pageCount: doc.page_count ?? null,
    inWorkspace: Boolean(doc.in_workspace),
    workflowNotes: doc.workflow_notes ?? null,
    confidence: typeof doc.confidence === "number" ? doc.confidence : null,
    correctedAt: doc.corrected_at ?? null,
  };
}

function AppInner() {
  const initialUiPreferences = readUiPreferences();
  const [documents, setDocuments] = useState<Document[]>([]);
  const [deletedQueue, setDeletedQueue] = useState<
    { doc: Document; timeoutId: ReturnType<typeof setTimeout> }[]
  >([]);
  const pendingDeleteIdsRef = useRef<Set<string>>(new Set());
  const [filters, setFilters] = useState<FilterState>({
    searchText: "",
    selectedTags: [],
    selectedDocumentTypes: [],
    author: "",
    dateRange: "",
    startDate: undefined,
    endDate: undefined,
    tagMatchMode: "any",
    showUnreliableData: false,
    recentlyCorrectedOnly: false,
  });

  const [selectedDocument, setSelectedDocument] = useState<Document | null>(
    null,
  );
  const [workflowEditorOpen, setWorkflowEditorOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"compact" | "grouped">(
    () => initialUiPreferences.viewMode,
  );
  const [darkMode, setDarkMode] = useState<boolean>(
    () => initialUiPreferences.darkMode,
  );
  const [isAdmin, setIsAdmin] = useState(false);
  const [canReviewCorrections, setCanReviewCorrections] = useState(false);
  const [correctionQueueCount, setCorrectionQueueCount] = useState(0);
  const [correctionFocusVersionId, setCorrectionFocusVersionId] = useState<string | null>(null);
  const [versionModalDoc, setVersionModalDoc] = useState<Document | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"documents" | "workspace" | "upload" | "admin" | "correction">(
    "documents",
  );
  const [tagPool, setTagPool] = useState<string[]>([]);
  const [documentTypeCatalog, setDocumentTypeCatalog] = useState<TagCatalogItem[]>([]);
  const [editingTagsDoc, setEditingTagsDoc] = useState<Document | null>(null);
  const [pdfAnnotationDoc, setPdfAnnotationDoc] = useState<Document | null>(null);
  const [duePayments, setDuePayments] = useState<DuePayment[]>([]);
  const [duePaymentsLoading, setDuePaymentsLoading] = useState(false);
  const [markingPaidId, setMarkingPaidId] = useState<string | null>(null);
  const [accessPermissions, setAccessPermissions] = useState<Set<string>>(
    new Set(),
  );
  const [duePaymentsWindowDays, setDuePaymentsWindowDays] = useState(7);
  const [liveSyncEnabled, setLiveSyncEnabled] = useState(true);

  const [headerVisible, setHeaderVisible] = useState(true);
  const [bulkBarVisible, setBulkBarVisible] = useState(true);
  const [leftPanelVisible, setLeftPanelVisible] = useState(true);
  const [rightPanelVisible, setRightPanelVisible] = useState(true);

  const [upperGroup, setUpperGroup] = useState<GroupField>("vendor");
  const [lowerGroup, setLowerGroup] = useState<GroupField>("documentType");

  //business license tracking
  const [appView, setAppView] = useState<"dms" | "licensing">("dms");

  const preferencesReadyRef = useRef(false);
  const skipNextPreferencePersistRef = useRef(false);
  const searchTextRef = useRef("");
  const barRef = useRef<HTMLDivElement>(null);

  const msUntilNextMidnight = () => {
    const now = new Date();
    const next = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      1,
      0,
    );
    return next.getTime() - now.getTime();
  };

  const handleLogout = () => {
    sessionStorage.removeItem("access_token");
    sessionStorage.removeItem("user");
    window.location.reload();
  };

  const selection = useSelection();

  /**
   * Load documents
   */
  const refreshDocuments = async (query = searchTextRef.current) => {
    const apiDocs = (await listDocuments(query.trim() || undefined)) as any[];
    const baseDocs = apiDocs.map(mapApiDocument);
    const visibleDocumentIds = new Set(baseDocs.map((doc) => doc.id));
    for (const pendingId of pendingDeleteIdsRef.current) {
      if (!visibleDocumentIds.has(pendingId)) {
        pendingDeleteIdsRef.current.delete(pendingId);
      }
    }
    setDocuments(
      baseDocs.filter((doc) => !pendingDeleteIdsRef.current.has(doc.id)),
    );
  };

  // wait until backend actually returns the uploaded file
  const waitForDocument = async (
    filename: string,
    retries = 6,
    delay = 300,
  ): Promise<any[] | null> => {
    for (let i = 0; i < retries; i++) {
      const docs = (await listDocuments()) as any[];

      if (docs.some((d) => d.filename === filename)) {
        return docs;
      }

      await new Promise((res) => setTimeout(res, delay));
    }

    return null;
  };

  const refreshTagPool = async () => {
    const data = await listTagPool();
    setTagPool(tagsForDisplay(data.tags ?? []));
  };

  const refreshDocumentTypes = async () => {
    const catalog = await listTagCatalog();
    setDocumentTypeCatalog(catalog.filter((tag) => tag.kind === "document_type"));
  };

  const refreshDuePayments = async () => {
    if (!accessPermissions.has("document.due_payments")) {
      setDuePayments([]);
      setDuePaymentsLoading(false);
      return;
    }
    setDuePaymentsLoading(true);
    try {
      const items = await listUpcomingDuePayments(duePaymentsWindowDays);
      setDuePayments(
        items.map((item) => ({
          documentId: item.document_id,
          versionId: item.version_id,
          filename: item.filename,
          dueDate: item.due_date,
        })),
      );
    } finally {
      setDuePaymentsLoading(false);
    }
  };

  const handleMarkPaymentPaid = async (item: DuePayment) => {
    if (markingPaidId) return;
    setMarkingPaidId(item.documentId);
    try {
      await updatePaymentStatus(item.documentId, true);
      await refreshDuePayments();
      toast.success(`${item.filename} marked as paid`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not mark payment as paid");
    } finally {
      setMarkingPaidId(null);
    }
  };

  const refreshCorrectionQueueCount = async () => {
    if (!canReviewCorrections) return;
    const queue = await apiFetch<{ id: string }[]>("/correction-queue");
    setCorrectionQueueCount(queue.length);
  };

  const pollDocumentStatus = async (documentId: string) => {
    const maxAttempts = 45;
    const delayMs = 2000;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const docs = (await listDocuments()) as any[];
      const current = docs.find((doc) => doc.id === documentId);
      if (!current) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      const next = mapApiDocument(current);
      setDocuments((prev) =>
        prev.map((doc) => (doc.id === documentId ? next : doc)),
      );

      if (normalizeWorkflowStatus(next.workflow).toLowerCase() !== "processing") {
        await refreshCorrectionQueueCount().catch(() => undefined);
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    toast.info("Processing is still running in the background.");
    await refreshCorrectionQueueCount().catch(() => undefined);
  };

  useEffect(() => {
    refreshDocuments().catch(() => toast.error("Failed to load documents"));
    refreshTagPool().catch(() => toast.error("Failed to load tags"));
    refreshDocumentTypes().catch(() => toast.error("Failed to load document types"));
    refreshDuePayments().catch(() =>
      toast.error("Failed to load due payments"),
    );
  }, []);

  useEffect(() => {
    getMyAccess()
      .then((access) => {
        const hasAdminUsers = access.permissions.includes("admin.users");
        const hasAdminRoles = access.permissions.includes("admin.roles");
        const hasAdminTraining = access.permissions.includes("admin.training");
        setAccessPermissions(new Set(access.permissions));
        setIsAdmin(hasAdminUsers || hasAdminRoles || hasAdminTraining);
        const hasCorrectionAccess = access.permissions.includes("document.correction_review");
        setCanReviewCorrections(hasCorrectionAccess);
      })
      .catch(() => {
        setIsAdmin(false);
        setAccessPermissions(new Set());
      });
  }, []);

  useEffect(() => {
    if (!canReviewCorrections) {
      setCorrectionQueueCount(0);
      return;
    }
    refreshCorrectionQueueCount().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canReviewCorrections]);

  useEffect(() => {
    refreshDocuments().catch(() => toast.error("Failed to load documents"));
    refreshTagPool().catch(() => toast.error("Failed to load tags"));
    refreshDuePayments().catch(() =>
      toast.error("Failed to load due payments"),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessPermissions, duePaymentsWindowDays]);

  useEffect(() => {
    // Disable live sync when PDF annotation modal is open
    if (!liveSyncEnabled || pdfAnnotationDoc) return;

    const intervalId = window.setInterval(() => {
      refreshDocuments().catch(() => undefined);
      refreshTagPool().catch(() => undefined);
      refreshCorrectionQueueCount().catch(() => undefined);
    }, 30000);

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refreshDocuments().catch(() => undefined);
        refreshTagPool().catch(() => undefined);
        refreshCorrectionQueueCount().catch(() => undefined);
      }
    };

    window.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [liveSyncEnabled, pdfAnnotationDoc]);

  useEffect(() => {
    getCurrentUserProfile()
      .then((user) => {
        const nextDarkMode = Boolean(user.ui_dark_mode);
        const nextViewMode = user.ui_view_mode === "grouped" ? "grouped" : "compact";
        // Set ready BEFORE state updates so the skip ref is consumed correctly
        preferencesReadyRef.current = true;
        skipNextPreferencePersistRef.current = true;
        setDarkMode(nextDarkMode);
        setViewMode(nextViewMode);
        persistUiPreferences({ darkMode: nextDarkMode, viewMode: nextViewMode });
        applyUiThemeClass(nextDarkMode);
      })
      .catch(() => {
        // Still mark ready on failure so manual toggles save normally
        preferencesReadyRef.current = true;
      });
  }, []);

  useEffect(() => {
    persistUiPreferences({ darkMode, viewMode });
    applyUiThemeClass(darkMode);

    if (!preferencesReadyRef.current) return;
    if (skipNextPreferencePersistRef.current) {
      skipNextPreferencePersistRef.current = false;
      return;
    }
    updateCurrentUserProfile({
      ui_dark_mode: darkMode,
      ui_view_mode: viewMode,
    }).catch(() => undefined);
  }, [darkMode, viewMode]);

  useEffect(() => {
    searchTextRef.current = filters.searchText;
  }, [filters.searchText]);

  useEffect(() => {
    let timeoutId: number | null = null;
    let intervalId: number | null = null;
    let cancelled = false;

    const scheduleDailyRefresh = () => {
      timeoutId = window.setTimeout(() => {
        if (cancelled) return;
        refreshDuePayments().catch(() => undefined);
        intervalId = window.setInterval(() => {
          refreshDuePayments().catch(() => undefined);
        }, 24 * 60 * 60 * 1000);
      }, msUntilNextMidnight());
    };

    scheduleDailyRefresh();
    return () => {
      cancelled = true;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (intervalId !== null) window.clearInterval(intervalId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessPermissions, duePaymentsWindowDays]);

  /**
   * Filters
   */
  const availableTags = useMemo(() => {
    const tags = new Set<string>();
    documents.forEach((d) => d.tags.forEach((t) => tags.add(t)));
    tagPool.forEach((t) => tags.add(t));
    return Array.from(tags).sort();
  }, [documents, tagPool]);

  const availableAuthors = useMemo(() => {
    return Array.from(new Set(documents.map((d) => d.author)));
  }, [documents]);

  const availableDocumentTypes = useMemo(
    () => documentTypeCatalog.map((tag) => tag.name),
    [documentTypeCatalog],
  );

  const filteredDocuments = useMemo(() => {
    return documents.filter((doc) => {
      if (filters.searchText) {
        const q = filters.searchText.toLowerCase();
        const haystack = [
          doc.name,
          doc.author,
          doc.vendor ?? "",
          doc.documentType ?? "",
          doc.project ?? "",
          ...(doc.tags ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      if (filters.selectedTags.length) {
        const match =
          filters.tagMatchMode === "all"
            ? filters.selectedTags.every((t) => doc.tags.includes(t))
            : filters.selectedTags.some((t) => doc.tags.includes(t));
        if (!match) return false;
      }

      if (filters.selectedDocumentTypes.length && !filters.selectedDocumentTypes.includes(doc.documentType ?? "")) return false;

      if (filters.author && doc.author !== filters.author) return false;

      if (filters.showUnreliableData && !(doc.confidence == null || doc.confidence < 0.7)) return false;
      if (filters.recentlyCorrectedOnly) {
        const correctedAt = doc.correctedAt ? new Date(doc.correctedAt).getTime() : NaN;
        if (!Number.isFinite(correctedAt) || correctedAt < Date.now() - 30 * 24 * 60 * 60 * 1000) return false;
      }

      if (filters.dateRange) {
        const docDate = doc.date ? new Date(`${doc.date}T00:00:00`) : null;
        if (!docDate || Number.isNaN(docDate.getTime())) return false;

        const today = new Date();
        const now = new Date(
          today.getFullYear(),
          today.getMonth(),
          today.getDate(),
        );

        if (filters.dateRange === "today") {
          if (docDate.getTime() !== now.getTime()) return false;
        } else if (filters.dateRange === "week") {
          const weekStart = new Date(now);
          weekStart.setDate(now.getDate() - now.getDay());
          if (docDate < weekStart || docDate > now) return false;
        } else if (filters.dateRange === "month") {
          if (
            docDate.getFullYear() !== now.getFullYear() ||
            docDate.getMonth() !== now.getMonth()
          ) {
            return false;
          }
        } else if (filters.dateRange === "quarter") {
          const currentQuarter = Math.floor(now.getMonth() / 3);
          const docQuarter = Math.floor(docDate.getMonth() / 3);
          if (
            docDate.getFullYear() !== now.getFullYear() ||
            docQuarter !== currentQuarter
          ) {
            return false;
          }
        } else if (filters.dateRange === "year") {
          if (docDate.getFullYear() !== now.getFullYear()) return false;
        } else if (filters.dateRange === "custom") {
          if (!filters.startDate || !filters.endDate) return false;

          const start = new Date(
            filters.startDate.getFullYear(),
            filters.startDate.getMonth(),
            filters.startDate.getDate(),
          );
          const end = new Date(
            filters.endDate.getFullYear(),
            filters.endDate.getMonth(),
            filters.endDate.getDate(),
          );

          if (docDate < start || docDate > end) return false;
        }
      }

      return true;
    });
  }, [documents, filters]);

  const workspaceDocuments = useMemo(
    () => filteredDocuments.filter((doc) => doc.inWorkspace),
    [filteredDocuments],
  );

  const handleClearWorkspace = async () => {
    const toRemove = documents.filter((d) => d.inWorkspace);
    await Promise.allSettled(
      toRemove.map((doc) => updateDocumentWorkspace(doc.id, false))
    );
    setDocuments((prev) =>
      prev.map((d) => d.inWorkspace ? { ...d, inWorkspace: false } : d)
    );
    toast.success("Workspace cleared");
  };

  useEffect(() => {
    if (!documents.length && !searchTextRef.current) return;
    // Don't refresh when PDF annotation modal is open
    if (pdfAnnotationDoc) return;

    const timeoutId = window.setTimeout(() => {
      refreshDocuments().catch(() => toast.error("Failed to load documents"));
    }, 250);

    return () => window.clearTimeout(timeoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.searchText, pdfAnnotationDoc]);

  /**
   * Actions
   */
  // const handleUpload = async (files: File[]) => {
  //   let successCount = 0;
  //   let failureCount = 0;

  //   for (const file of files) {
  //     try {
  //       await uploadDocument(file);
  //       successCount++;
  //     } catch (err: any) {
  //       failureCount++;

  //       // Optional: surface duplicate vs generic error
  //       if (err?.status === 409) {
  //         toast.error(`Duplicate file: ${file.name}`);
  //       } else {
  //         toast.error(`Failed to upload ${file.name}`);
  //       }

  //       // IMPORTANT: continue loop, do NOT throw
  //     }
  //   }

  //   if (successCount && !failureCount) {
  //     toast(
  //       <div className="flex items-center gap-3">
  //         <CheckCircle2 className="w-5 h-5 text-green-600" />
  //         <span>{successCount} file(s) uploaded</span>
  //       </div>
  //     );
  //   } else if (successCount && failureCount) {
  //     toast(
  //       <div className="flex items-center gap-3">
  //         <AlertTriangle className="w-5 h-5 text-yellow-600" />
  //         <span>
  //           {successCount} uploaded, {failureCount} failed
  //         </span>
  //       </div>
  //     );
  //   }
  // };

  const handleFileUpload = async (file: File) => {
    const loadingToastId = toast.loading(`Uploading ${file.name}...`);
    try {
      const uploaded = (await uploadDocument(file)) as { id?: string };

      // wait until backend actually returns the file
      const docs = await waitForDocument(file.name);

      if (docs) {
        setDocuments(docs.map(mapApiDocument));
      } else {
        // fallback if timing fails
        await refreshDocuments();
      }

      if (uploaded.id) {
        void pollDocumentStatus(uploaded.id);
      }

      // refresh supporting data without failing the upload toast if one panel is unavailable
      await Promise.allSettled([refreshTagPool(), refreshDuePayments()]);
      toast.success(`${file.name} uploaded`);
    } catch (error) {
      toast.error(`Failed to upload ${file.name}: ${error instanceof Error ? error.message : "Unknown error"}`);
      throw error;
    } finally {
      toast.dismiss(loadingToastId);
    }
  };

  const DELETE_UNDO_DELAY_MS = 30_000;

  const handleDelete = (doc: Document) => {
    pendingDeleteIdsRef.current.add(doc.id);

    // Remove from UI immediately
    setDocuments((prev) => prev.filter((d) => d.id !== doc.id));

    // Schedule backend delete
    const timeoutId = setTimeout(async () => {
      try {
        await deleteDocument(doc.id);
        setDeletedQueue((prev) =>
          prev.filter((item) => item.doc.id !== doc.id),
        );
        await refreshCorrectionQueueCount().catch(() => undefined);
      } catch {
        pendingDeleteIdsRef.current.delete(doc.id);
        toast.error(`Failed to delete ${doc.name}`);
        await refreshDocuments();
      }
    }, DELETE_UNDO_DELAY_MS);

    // Add to deleted queue
    setDeletedQueue((prev) => [...prev, { doc, timeoutId }]);

    // Show toast with Undo button
    const toastId = toast(
      <div className="flex min-w-0 items-center gap-4">
        <span className="min-w-0 break-words">
          {doc.name} deleted. Removal may take a few seconds to complete.
        </span>
        <button
          className="shrink-0 whitespace-nowrap underline text-blue-600"
          onClick={() => {
            clearTimeout(timeoutId); // cancel backend delete
            pendingDeleteIdsRef.current.delete(doc.id);
            setDocuments((prev) => [...prev, doc]); // restore UI
            setDeletedQueue((prev) =>
              prev.filter((item) => item.doc.id !== doc.id),
            );
            toast.dismiss(toastId);
          }}
        >
          Undo
        </button>
      </div>,
      { duration: DELETE_UNDO_DELAY_MS },
    );
  };

  // const handleBulkDelete = async () => {
  //   const docsToDelete = Array.from(selection.selected.values());

  //   docsToDelete.forEach((doc) => {
  //     // Remove from UI
  //     setDocuments((prev) => prev.filter((d) => d.id !== doc.id));

  //     const timeoutId = setTimeout(async () => {
  //       try {
  //         await deleteDocument(doc.id);
  //         setDeletedQueue((prev) => prev.filter((item) => item.doc.id !== doc.id));
  //       } catch {
  //         toast.error(`Failed to delete ${doc.name}`);
  //         await refreshDocuments();
  //       }
  //     }, 5000);

  //     setDeletedQueue((prev) => [...prev, { doc, timeoutId }]);

  //     const toastId = toast(
  //       <div className="flex items-center gap-4">
  //         <span>{doc.name} deleted</span>
  //         <button
  //           className="underline text-blue-600"
  //           onClick={() => {
  //             clearTimeout(timeoutId);
  //             setDocuments((prev) => [...prev, doc]);
  //             setDeletedQueue((prev) => prev.filter((item) => item.doc.id !== doc.id));
  //             toast.dismiss(toastId);
  //           }}
  //         >
  //           Undo
  //         </button>
  //       </div>,
  //       { duration: 5000 }
  //     );
  //   });

  //   selection.clear();
  // };

  const handlePreview = (doc: Document) => {
    // Open PDF annotator for PDF files
    if (isPdfFilename(doc.name)) {
      setPdfAnnotationDoc(doc);
      return;
    }

    const token = sessionStorage.getItem("access_token");
    const previewWindow = openLoadingPreviewWindow(doc.name);
    if (!previewWindow) {
      toast.error("Popup blocked");
      return;
    }

    fetch(`${API_BASE_URL}/documents/${doc.id}/preview`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (res) => {
        if (res.status === 401) {
          sessionStorage.removeItem("access_token");
          previewWindow.fail();
          window.location.reload();
          return;
        }
        if (!res.ok) throw new Error("Preview failed");
        if (isOfficeFilename(doc.name)) {
          previewWindow.finish(await res.text());
          return;
        }
        previewWindow.finish(await res.blob());
      })
      .catch(() => {
        previewWindow.fail();
        toast.error("Preview failed");
      });
  };

  const handlePreviewById = (documentId: string) => {
    const doc = documents.find((item) => item.id === documentId);
    if (doc) {
      handlePreview(doc);
      return;
    }
    toast.error("Document not found for preview");
  };

  const handleDownload = async (doc: Document) => {
    const token = sessionStorage.getItem("access_token");
    const res = await fetch(`${API_BASE_URL}/documents/${doc.id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (res.status === 401) {
      sessionStorage.removeItem("access_token");
      window.location.reload();
      return;
    }
    if (!res.ok) {
      toast.error("Download failed");
      return;
    }

    await saveResponseAsFile(res, doc.name);
  };

  const handleReprocess = async (doc: Document) => {
    try {
      await reprocessDocument(doc.id);
      toast.success(`Reprocessing started for ${doc.name}`);
      await refreshDocuments();
      await refreshTagPool();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : `Failed to reprocess ${doc.name}`,
      );
    }
  };

  const handleCancelProcessing = async (doc: Document) => {
    try {
      await cancelDocumentProcessing(doc.id);
      toast.success(`Processing cancelled for ${doc.name}`);
      await refreshDocuments();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : `Failed to cancel ${doc.name}`,
      );
    }
  };

  const handleManualCorrection = async (doc: Document) => {
    try {
      const result = await startManualCorrection(doc.id);
      setCorrectionFocusVersionId(result.document_version_id);
      setActiveTab("correction");
      await refreshCorrectionQueueCount();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `Could not open ${doc.name} for correction`);
    }
  };

  const handleBulkDownload = async () => {
    const selectedDocs = Array.from(selection.selected.values());
    if (!selectedDocs.length) return;

    try {
      const blob = await bulkDownloadDocuments(
        selectedDocs.map((doc) => doc.id),
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `documents-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Bulk download failed",
      );
    }
  };

  const handleBulkReprocess = async () => {
    const selectedDocs = Array.from(selection.selected.values());
    if (!selectedDocs.length) return;

    const batchSize = 10;
    const batches = Array.from(
      { length: Math.ceil(selectedDocs.length / batchSize) },
      (_, index) => selectedDocs.slice(index * batchSize, (index + 1) * batchSize),
    );
    let completedCount = 0;
    let failedCount = 0;
    const toastId = "bulk-reprocess";

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
      const batch = batches[batchIndex];
      toast.loading(
        `Reprocessing batch ${batchIndex + 1} of ${batches.length} (${batch.length} documents)`,
        { id: toastId },
      );
      const submissions = await Promise.allSettled(
        batch.map((doc) => reprocessDocument(doc.id)),
      );
      const pendingIds = new Set<string>();
      submissions.forEach((result, index) => {
        if (result.status === "fulfilled") pendingIds.add(batch[index].id);
        else failedCount += 1;
      });

      while (pendingIds.size > 0) {
        const statuses = await Promise.all(
          Array.from(pendingIds, async (documentId) => {
            try {
              const document = await getDocument(documentId) as { status?: string | null };
              return { documentId, status: document.status?.toLowerCase() ?? null };
            } catch {
              return { documentId, status: null };
            }
          }),
        );
        for (const { documentId, status } of statuses) {
          if (status && status !== "processing") {
            pendingIds.delete(documentId);
            if (status === "failed") failedCount += 1;
            else completedCount += 1;
          }
        }
        if (pendingIds.size > 0) {
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
        }
      }
      await refreshDocuments();
    }

    if (failedCount === 0) {
      toast.success(`Reprocessing completed for ${completedCount} document(s)`, { id: toastId });
    } else {
      toast.error(
        `Reprocessing completed for ${completedCount} document(s); ${failedCount} failed`,
        { id: toastId },
      );
    }

    await refreshTagPool();
  };

  const handleBulkAddTags = async (tags: string[]) => {
    const selectedDocs = Array.from(selection.selected.values());
    const results = await Promise.allSettled(
      selectedDocs
        .filter((doc) => doc.currentVersionId)
        .map((doc) =>
          addDocumentVersionTags(doc.id, doc.currentVersionId!, tags),
        ),
    );
    const successCount = results.filter((r) => r.status === "fulfilled").length;
    const failCount = results.length - successCount;

    await refreshDocuments();
    await refreshTagPool();

    if (failCount === 0) {
      toast.success(`Added ${tags.length} tag(s) to ${successCount} document(s)`);
    } else {
      toast.error(`Added to ${successCount}, failed for ${failCount} document(s)`);
    }
  };

  const handleBulkRemoveTags = async (tags: string[]) => {
    const selectedDocs = Array.from(selection.selected.values());
    const results = await Promise.allSettled(
      selectedDocs
        .filter((doc) => doc.currentVersionId)
        .map((doc) =>
          removeDocumentVersionTags(doc.id, doc.currentVersionId!, tags),
        ),
    );
    const successCount = results.filter((r) => r.status === "fulfilled").length;
    const failCount = results.length - successCount;

    await refreshDocuments();
    await refreshTagPool();

    if (failCount === 0) {
      toast.success(`Removed ${tags.length} tag(s) from ${successCount} document(s)`);
    } else {
      toast.error(`Removed from ${successCount}, failed for ${failCount} document(s)`);
    }
  };

  const handleBulkSetWorkflow = async (
    status: "failed" | "uploaded" | "needs review" | "reviewed",
  ) => {
    const selectedDocs = Array.from(selection.selected.values());
    const results = await Promise.allSettled(
      selectedDocs.map((doc) =>
        updateDocumentWorkflow(doc.id, { status, notes: "" }),
      ),
    );
    const successCount = results.filter((r) => r.status === "fulfilled").length;
    const failCount = results.length - successCount;

    // Optimistically update UI for succeeded docs; a full refresh would
    // overwrite notes fields so we only patch the workflow status locally.
    setDocuments((prev) =>
      prev.map((doc) =>
        selection.selected.has(doc.id)
          ? { ...doc, workflow: normalizeWorkflowStatus(status) }
          : doc,
      ),
    );

    if (failCount === 0) {
      toast.success(`Workflow set to "${status}" for ${successCount} document(s)`);
    } else {
      toast.error(`Updated ${successCount}, failed for ${failCount} document(s)`);
    }
  };

  const handleBulkMoveProject = async (projectName: string) => {
    const selectedDocs = Array.from(selection.selected.values());
    const results = await Promise.allSettled(
      selectedDocs.map((doc) => moveDocumentProject(doc.id, projectName)),
    );
    const successCount = results.filter((r) => r.status === "fulfilled").length;
    const failCount = results.length - successCount;

    await refreshDocuments();

    if (failCount === 0) {
      toast.success(`Moved ${successCount} document(s) to project: ${projectName}`);
    } else {
      toast.error(`Moved ${successCount}, failed for ${failCount} document(s)`);
    }

    selection.clear();
  };

  const handleEditWorkflow = (doc: Document) => {
    setSelectedDocument(doc);
    setWorkflowEditorOpen(true);
  };

  const handleSaveWorkflow = async (
    documentId: string,
    workflow: "failed" | "uploaded" | "needs review" | "reviewed",
    notes: string,
  ) => {
    const response = await updateDocumentWorkflow(documentId, {
      status: workflow,
      notes,
    });
    setDocuments((prev) =>
      prev.map((doc) =>
        doc.id === documentId
          ? {
            ...doc,
            workflow: normalizeWorkflowStatus(response.status),
            workflowNotes: response.notes,
          }
          : doc,
      ),
    );
    setSelectedDocument((prev) =>
      prev && prev.id === documentId
        ? {
          ...prev,
          workflow: normalizeWorkflowStatus(response.status),
          workflowNotes: response.notes,
        }
        : prev,
    );
    toast.success("Workflow updated");
  };

  const handleWorkspaceToggle = async (doc: Document) => {
    const next = !doc.inWorkspace;
    setDocuments((prev) =>
      prev.map((item) =>
        item.id === doc.id ? { ...item, inWorkspace: next } : item,
      ),
    );
    try {
      const response = await updateDocumentWorkspace(doc.id, next);
      setDocuments((prev) =>
        prev.map((item) =>
          item.id === doc.id
            ? { ...item, inWorkspace: response.in_workspace }
            : item,
        ),
      );
    } catch (error) {
      setDocuments((prev) =>
        prev.map((item) =>
          item.id === doc.id ? { ...item, inWorkspace: !next } : item,
        ),
      );
      toast.error(
        error instanceof Error ? error.message : "Failed to update workspace flag",
      );
    }
  };

  const handleMoveProject = async (doc: Document, projectName: string) => {
    if (!accessPermissions.has("document.project_move")) {
      toast.error("You do not have permission to move projects");
      return;
    }
    try {
      const response = await moveDocumentProject(doc.id, projectName.trim());
      setDocuments((prev) =>
        prev.map((item) =>
          item.id === doc.id ? { ...item, tags: response.tags } : item,
        ),
      );
      toast.success(`Moved to project: ${response.project_tag}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to move project",
      );
    }
  };

  const handleRenameDocument = async (doc: Document, newName: string) => {
    const token = sessionStorage.getItem("access_token");
    const res = await fetch(`${API_BASE_URL}/documents/${doc.id}/name`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ name: newName }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to rename document");
    }

    const updated = await res.json();
    setDocuments((prev) =>
      prev.map((d) => (d.id === doc.id ? { ...d, name: updated.filename } : d)),
    );
  };

  const handleCreateStandaloneTag = async (rawTag: string) => {
    const result = await createTagPool(rawTag);
    setTagPool((prev) => Array.from(new Set([...prev, result.tag])).sort());
    toast.success(`Tag created: ${result.tag}`);
  };

  const handleCreateDocumentType = async (rawType: string) => {
    try {
      const created = await createDocumentType(rawType);
      setDocumentTypeCatalog((current) => [...current, created].sort((a, b) => a.name.localeCompare(b.name)));
      toast.success(`Document type created: ${formatDisplayTerm(created.name)}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create document type");
      throw error;
    }
  };

  const handleDeleteDocumentType = async (typeName: string) => {
    const type = documentTypeCatalog.find((item) => item.name === typeName);
    if (!type) return;
    try {
      await deleteDocumentType(type.id);
      setDocumentTypeCatalog((current) => current.filter((item) => item.id !== type.id));
      setFilters((current) => ({
        ...current,
        selectedDocumentTypes: current.selectedDocumentTypes.filter((item) => item !== type.name),
      }));
      toast.success(`Document type deleted: ${formatDisplayTerm(type.name)}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete document type");
    }
  };

  const handleDeletePoolTag = async (tag: string) => {
    if (!accessPermissions.has("tags.delete") && !accessPermissions.has("tags.edit")) {
      toast.error("You do not have permission to delete tags from pool");
      return;
    }
    await deleteTagPool(tag);
    setTagPool((prev) => prev.filter((t) => t !== tag));
    setDocuments((prev) =>
      prev.map((doc) => ({
        ...doc,
        tags: doc.tags.filter((t) => t !== tag),
      })),
    );
    toast.success(`Tag removed from pool: ${tag}`);
  };

  const handleSaveDocumentTags = async (
    payload: { tags: string[]; dueDate: string | null; documentTypeTagId?: string | null },
    targetDoc?: Document | null,
  ) => {
    const doc = targetDoc ?? editingTagsDoc;
    if (!doc) return;
    if (!doc.currentVersionId) {
      toast.error("Document has no current version to tag");
      return;
    }
    const createCalls = payload.tags.map((tag) =>
      createTagPool(tag).catch(() => null),
    );
    await Promise.all(createCalls);
    const response = await replaceDocumentVersionTags(
      doc.id,
      doc.currentVersionId,
      payload.tags,
    );
    const nextTypeId = payload.documentTypeTagId ?? null;
    if (nextTypeId !== (doc.documentTypeTagId ?? null)) {
      await setDocumentTypeTag(doc.id, nextTypeId);
    }
    await updateDocumentDueDate(doc.id, payload.dueDate);

    setDocuments((prev) =>
      prev.map((d) =>
        d.id === doc.id
          ? { ...d, tags: response.tags ?? [], dueDate: payload.dueDate }
          : d,
      ),
    );
    if (doc.id === selectedDocument?.id) {
      setSelectedDocument((prev) =>
        prev ? { ...prev, tags: response.tags ?? [], dueDate: payload.dueDate } : prev,
      );
    }
    await refreshDocuments();
    await refreshTagPool();
    await refreshDuePayments();
    toast.success("Document details updated");
  };

  return (
    <DndProvider backend={HTML5Backend}>
      <div
        className={`flex h-screen w-full overflow-hidden ${darkMode ? "bg-gray-900 text-white" : ""}`}
      >
        {/* Sidebar — fixed height, independent scroll */}
        <div className={`hidden lg:flex lg:flex-col shrink-0 h-full border-r transition-all duration-200 ${darkMode ? "border-gray-700 bg-gray-900" : "border-gray-200 bg-white"} ${leftPanelVisible ? "" : "w-8"}`}>
          {leftPanelVisible ? (
            <div className="flex-1 overflow-y-auto">
              <SearchFilters
                filters={filters}
                onFiltersChange={setFilters}
                availableTags={availableTags}
                availableDocumentTypes={availableDocumentTypes}
                availableAuthors={availableAuthors}
                onCreateTag={handleCreateStandaloneTag}
                onDeleteTagFromPool={handleDeletePoolTag}
                onCreateDocumentType={handleCreateDocumentType}
                onDeleteDocumentType={handleDeleteDocumentType}
                canCreateDocumentType={accessPermissions.has("tags.document_type_create")}
                canDeleteDocumentType={accessPermissions.has("tags.document_type_delete")}
                canDeleteTagFromPool={
                  accessPermissions.has("tags.delete") ||
                  accessPermissions.has("tags.edit")
                }
                darkMode={darkMode}
                variant="sidebar"
                headerAction={
                  <button
                    onClick={() => setLeftPanelVisible(false)}
                    className={`flex items-center justify-center w-6 h-6 rounded-full border text-sm font-bold transition-colors ${darkMode ? "border-gray-600 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white" : "border-gray-300 bg-white text-gray-500 hover:bg-gray-100 hover:text-gray-800"}`}
                    title="Collapse filters"
                  >
                    ‹
                  </button>
                }
              />
            </div>
          ) : (
            <div className="flex flex-col items-center pt-3">
              <button
                onClick={() => setLeftPanelVisible(true)}
                className={`flex items-center justify-center w-6 h-6 rounded-full border text-sm font-bold transition-colors ${darkMode ? "border-gray-600 bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white" : "border-gray-300 bg-white text-gray-500 hover:bg-gray-100 hover:text-gray-800"}`}
                title="Expand filters"
              >
                ›
              </button>
            </div>
          )}
        </div>

        <Drawer open={filtersOpen} onOpenChange={setFiltersOpen} direction="left">
          <DrawerContent className="p-0">
            <SearchFilters
              filters={filters}
              onFiltersChange={setFilters}
              availableTags={availableTags}
              availableDocumentTypes={availableDocumentTypes}
              availableAuthors={availableAuthors}
              onCreateTag={handleCreateStandaloneTag}
              onDeleteTagFromPool={handleDeletePoolTag}
              onCreateDocumentType={handleCreateDocumentType}
              onDeleteDocumentType={handleDeleteDocumentType}
              canCreateDocumentType={accessPermissions.has("tags.document_type_create")}
              canDeleteDocumentType={accessPermissions.has("tags.document_type_delete")}
              canDeleteTagFromPool={
                accessPermissions.has("tags.delete") ||
                accessPermissions.has("tags.edit")
              }
              darkMode={darkMode}
              variant="drawer"
            />
          </DrawerContent>
        </Drawer>

        {/* Main content — independent scroll */}
        <div className="flex min-w-0 flex-1 flex-col h-full overflow-hidden">
          {/* Header */}
          {headerVisible ? (
            <div className={`border-b px-4 py-4 sm:px-6 shrink-0 sticky top-0 z-20 ${darkMode ? "bg-gray-900" : "bg-white"}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {/* App switcher — icon group acts as a segmented mode toggle */}
                  <div className={`flex items-center rounded-lg border p-1 gap-1 ${darkMode ? "border-gray-700 bg-gray-800" : "border-gray-200 bg-gray-100"}`}>
                    <button
                      onClick={() => setAppView("dms")}
                      title="Document Management System"
                      className={`flex items-center justify-center w-8 h-8 rounded-md transition-colors ${appView === "dms"
                        ? "bg-blue-600 text-white shadow-sm"
                        : darkMode
                          ? "text-gray-400 hover:text-gray-200 hover:bg-gray-700"
                          : "text-gray-400 hover:text-gray-700 hover:bg-white"
                        }`}
                    >
                      <FileText className="w-5 h-5" />
                    </button>
                    <button
                      onClick={() => setAppView("licensing")}
                      title="Business License Tracker"
                      className={`flex items-center justify-center w-8 h-8 rounded-md transition-colors ${appView === "licensing"
                        ? "bg-blue-600 text-white shadow-sm"
                        : darkMode
                          ? "text-gray-400 hover:text-gray-200 hover:bg-gray-700"
                          : "text-gray-400 hover:text-gray-700 hover:bg-white"
                        }`}
                    >
                      <BadgeCheck className="w-5 h-5" />
                    </button>
                  </div>

                  <div>
                    <h1 className="text-2xl">
                      {appView === "dms" ? "Document Management System" : "Business License Tracker"}
                    </h1>
                    <p className="text-sm text-gray-500">
                      {appView === "dms" ? `${filteredDocuments.length} document(s)` : "BC regulatory registry"}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href="/software_licenses.html"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium transition-colors ${darkMode
                      ? "border-gray-700 text-gray-200 hover:bg-gray-800"
                      : "border-gray-200 text-gray-700 hover:bg-gray-100"
                      }`}
                  >
                    <ExternalLink className="mr-2 h-4 w-4" />
                    Software Licenses
                  </a>
                  <Button
                    variant="outline"
                    className="lg:hidden"
                    onClick={() => setFiltersOpen(true)}
                  >
                    <SlidersHorizontal className="mr-2 h-4 w-4" />
                    Show Filters
                  </Button>
                  <Button variant="outline" onClick={() => setHeaderVisible(v => !v)}>
                    {headerVisible ? "Hide Header" : "Show Header"}
                  </Button>
                  <Button
                    variant={viewMode === "compact" ? "default" : "outline"}
                    onClick={() => setViewMode("compact")}
                  >
                    <AlignJustify className="w-4 h-4" />
                  </Button>
                  <Button
                    variant={viewMode === "grouped" ? "default" : "outline"}
                    onClick={() => setViewMode("grouped")}
                  >
                    <Layers className="w-4 h-4" />
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => setDarkMode(!darkMode)}
                  >
                    {darkMode ? <Sun /> : <Moon />}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => setLiveSyncEnabled((prev) => !prev)}
                  >
                    {liveSyncEnabled ? "Live Sync On" : "Live Sync Off"}
                  </Button>
                  <div
                    className={`mx-1 h-5 w-px ${darkMode ? "bg-gray-600" : "bg-gray-300"}`}
                  />
                  {isAdmin && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        setActiveTab((prev) =>
                          prev === "admin" ? "documents" : "admin",
                        )
                      }
                    >
                      <Shield className="mr-2 h-4 w-4" />
                      Admin
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => setProfileOpen(true)}>
                    <UserCircle2 className="mr-2 h-4 w-4" />
                    Profile
                  </Button>
                  <Button variant="outline" onClick={handleLogout}>
                    Log out
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className={`sticky top-0 z-20 flex px-2 py-1 border-b ${darkMode ? "bg-gray-900 border-gray-700" : "bg-white border-gray-200"}`}>
              <Button size="sm" variant="ghost" onClick={() => setHeaderVisible(true)}>Show Header</Button>
            </div>
          )}

          {/* Content + right panel row */}
          <div className="flex flex-1 overflow-hidden">

            {/* Center column */}
            <div className="flex-1 flex flex-col overflow-hidden">
              {appView === "licensing" ? (
                <div className="flex-1 overflow-y-auto">
                  <LicensingPage darkMode={darkMode} />
                </div>
              ) : (
                <Tabs
                  value={activeTab}
                  onValueChange={(value) =>
                    setActiveTab(value as "documents" | "workspace" | "upload" | "admin" | "correction")
                  }
                  className="flex flex-col flex-1 overflow-hidden"
                >
                  {/* Control panel */}
                  <div className={`shrink-0 px-4 pt-3 pb-2 border-b ${darkMode ? "bg-gray-900 border-gray-700" : "bg-white border-gray-200"}`}>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <TabsList className="flex-wrap sm:w-fit">
                          <TabsTrigger value="documents">
                            <FileText className="w-4 h-4 mr-2" />
                            Documents
                          </TabsTrigger>
                          <TabsTrigger value="workspace">
                            <Bookmark className="w-4 h-4 mr-2" />
                            Workspace
                          </TabsTrigger>
                          <TabsTrigger value="upload">
                            <UploadIcon className="w-4 h-4 mr-2" />
                            Upload
                          </TabsTrigger>
                          {canReviewCorrections && (
                            <TabsTrigger value="correction">
                              <ClipboardCheck className="w-4 h-4 mr-2" />
                              Correction Queue
                              {correctionQueueCount > 0 && (
                                <span
                                  className="ml-1 inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-amber-500 px-1 text-xs font-semibold text-white"
                                  aria-label={`${correctionQueueCount} documents need review`}
                                >
                                  {correctionQueueCount > 99 ? "99+" : correctionQueueCount}
                                </span>
                              )}
                            </TabsTrigger>
                          )}
                          <button
                            className="text-xs text-gray-400 hover:text-gray-600 px-2"
                            onClick={() => setBulkBarVisible(v => !v)}
                          >
                            {bulkBarVisible ? "Hide bar" : "Show bar"}
                          </button>
                        </TabsList>
                        {(activeTab === "documents" || activeTab === "workspace") && (
                          <div className={`flex items-center gap-2 text-sm ${darkMode ? "text-gray-300" : "text-gray-600"}`}>
                            <span className="font-medium">Group:</span>
                            <select
                              value={upperGroup}
                              onChange={(e) => { const v = e.target.value as GroupField; if (v !== lowerGroup) setUpperGroup(v); }}
                              className={`rounded border px-2 py-1 text-sm ${darkMode ? "bg-gray-800 border-gray-700 text-gray-100" : "bg-white border-gray-300"}`}
                            >
                              {(["project", "vendor", "documentType"] as GroupField[]).map((f) => (
                                <option key={f} value={f} disabled={f === lowerGroup}>
                                  {f === "project" ? "Project" : f === "vendor" ? "Vendor" : "Doc Type"}
                                </option>
                              ))}
                            </select>
                            <span className={darkMode ? "text-gray-500" : "text-gray-400"}>›</span>
                            <select
                              value={lowerGroup}
                              onChange={(e) => { const v = e.target.value as GroupField; if (v !== upperGroup) setLowerGroup(v); }}
                              className={`rounded border px-2 py-1 text-sm ${darkMode ? "bg-gray-800 border-gray-700 text-gray-100" : "bg-white border-gray-300"}`}
                            >
                              {(["project", "vendor", "documentType"] as GroupField[]).map((f) => (
                                <option key={f} value={f} disabled={f === upperGroup}>
                                  {f === "project" ? "Project" : f === "vendor" ? "Vendor" : "Doc Type"}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                      <Button variant="outline" size="sm" onClick={() => setRightPanelVisible(v => !v)}>
                        {rightPanelVisible ? "Hide Widgets" : "Widgets"}
                      </Button>
                    </div>
                    {bulkBarVisible && (
                      <div className="mt-2">
                        <BulkActionBar
                          count={selection.selected.size}
                          darkMode={darkMode}
                          availableTags={availableTags}
                          canDelete={accessPermissions.has("document.delete")}
                          onDownload={() => { void handleBulkDownload(); }}
                          onReprocess={() => { void handleBulkReprocess(); }}
                          onDelete={async () => {
                            for (const doc of selection.selected.values()) {
                              await handleDelete(doc);
                            }
                            selection.clear();
                          }}
                          onClear={selection.clear}
                          onBulkAddTags={handleBulkAddTags}
                          onBulkRemoveTags={handleBulkRemoveTags}
                          onBulkSetWorkflow={handleBulkSetWorkflow}
                          onBulkMoveProject={handleBulkMoveProject}
                          barRef={barRef}
                          onEscapeToTable={() => {
                            const el = selection.focusedId
                              ? document.querySelector<HTMLElement>(`[data-doc-id="${selection.focusedId}"]`)
                              : document.querySelector<HTMLElement>("[data-doc-id]");
                            el?.focus();
                          }}
                          documents={[]}
                        />
                      </div>
                    )}
                  </div>

                  {/* Scrollable content */}
                  <div className="flex-1 overflow-y-auto px-4 py-4 pb-24 sm:px-6">
                    <TabsContent value="documents" className="mt-2">
                      {viewMode === "compact" ? (
                        <CompactProjectView
                          documents={filteredDocuments}
                          onPreview={handlePreview}
                          onDownload={handleDownload}
                          onDelete={handleDelete}
                          onEditWorkflow={handleEditWorkflow}
                          onEditTags={(doc) => setEditingTagsDoc(doc)}
                          onMoveProject={
                            accessPermissions.has("document.project_move")
                              ? handleMoveProject
                              : undefined
                          }
                          onReprocess={handleReprocess}
                          onCancelProcessing={handleCancelProcessing}
                          onCorrectDocument={canReviewCorrections ? handleManualCorrection : undefined}
                          onOpenVersions={(doc) => setVersionModalDoc(doc)}
                          onToggleWorkspace={handleWorkspaceToggle}
                          availableTags={availableTags}
                          barRef={barRef}
                          darkMode={darkMode}
                          onRename={handleRenameDocument}
                          upperGroup={upperGroup}
                          lowerGroup={lowerGroup}
                        />
                      ) : viewMode === "grouped" ? (
                        <GroupedDocuments
                          documents={filteredDocuments}
                          onPreview={handlePreview}
                          onDownload={handleDownload}
                          onDelete={handleDelete}
                          onEditWorkflow={handleEditWorkflow}
                          onEditTags={(doc) => setEditingTagsDoc(doc)}
                          onMoveProject={
                            accessPermissions.has("document.project_move")
                              ? handleMoveProject
                              : undefined
                          }
                          onReprocess={handleReprocess}
                          onCancelProcessing={handleCancelProcessing}
                          onCorrectDocument={canReviewCorrections ? handleManualCorrection : undefined}
                          onToggleWorkspace={handleWorkspaceToggle}
                          availableTags={availableTags}
                          darkMode={darkMode}
                        />
                      ) : (
                        <div className="grid gap-4">
                          {filteredDocuments.map((doc) => (
                            <DocumentCard
                              key={doc.id}
                              document={doc}
                              onPreview={() => handlePreview(doc)}
                              onDownload={() => handleDownload(doc)}
                              onDelete={() => handleDelete(doc)}
                              onEditWorkflow={() => handleEditWorkflow(doc)}
                              onEditTags={() => setEditingTagsDoc(doc)}
                              onMoveProject={
                                accessPermissions.has("document.project_move")
                                  ? handleMoveProject
                                  : undefined
                              }
                              onReprocess={handleReprocess}
                              onCancelProcessing={handleCancelProcessing}
                              onCorrectDocument={canReviewCorrections ? handleManualCorrection : undefined}
                              availableTags={availableTags}
                              onRename={handleRenameDocument}
                            />
                          ))}
                        </div>
                      )}
                    </TabsContent>

                    <TabsContent value="workspace" className="mt-2">
                      <div className="flex justify-end mb-3">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={handleClearWorkspace}
                          disabled={workspaceDocuments.length === 0}
                        >
                          Clear Workspace
                        </Button>
                      </div>
                      <CompactProjectView
                        documents={workspaceDocuments}
                        onPreview={handlePreview}
                        onDownload={handleDownload}
                        onDelete={handleDelete}
                        onEditWorkflow={handleEditWorkflow}
                        onEditTags={(doc) => setEditingTagsDoc(doc)}
                        onMoveProject={
                          accessPermissions.has("document.project_move")
                            ? handleMoveProject
                            : undefined
                        }
                        onReprocess={handleReprocess}
                        onCancelProcessing={handleCancelProcessing}
                        onCorrectDocument={canReviewCorrections ? handleManualCorrection : undefined}
                        onOpenVersions={(doc) => setVersionModalDoc(doc)}
                        onToggleWorkspace={handleWorkspaceToggle}
                        availableTags={availableTags}
                        barRef={barRef}
                        darkMode={darkMode}
                        onRename={handleRenameDocument}
                        upperGroup={upperGroup}
                        lowerGroup={lowerGroup}
                      />
                    </TabsContent>

                    <TabsContent value="upload" className="mt-2">
                      <UploadZone
                        onFileUploaded={handleFileUpload}
                        darkMode={darkMode}
                      />
                    </TabsContent>

                    {isAdmin && (
                      <TabsContent value="admin" className="mt-2">
                        <RolesPage
                          darkMode={darkMode}
                          onBackToDocuments={() => setActiveTab("documents")}
                        />
                      </TabsContent>
                    )}

                    {canReviewCorrections && (
                      <TabsContent value="correction" className="mt-2 h-full">
                        <CorrectionQueuePage
                          darkMode={darkMode}
                          focusVersionId={correctionFocusVersionId}
                          onFocusHandled={() => setCorrectionFocusVersionId(null)}
                          onDocumentChanged={() => {
                            void refreshDocuments();
                            void refreshTagPool();
                            void refreshDuePayments();
                            void refreshCorrectionQueueCount();
                          }}
                        />
                      </TabsContent>
                    )}
                  </div>
                </Tabs>
              )}
            </div>

            {/* Right panel — widgets column — MUST be inside the flex row div */}
            {rightPanelVisible && (
              <div className={`hidden lg:flex lg:flex-col shrink-0 w-80 h-full border-l overflow-y-auto ${darkMode ? "border-gray-700 bg-gray-900" : "border-gray-200 bg-white"}`}>
                <div className="p-4">
                  <UpcomingDuePaymentsPanel
                    items={duePayments}
                    loading={duePaymentsLoading}
                    darkMode={darkMode}
                    onPreview={(item) => handlePreviewById(item.documentId)}
                    onMarkPaid={handleMarkPaymentPaid}
                    markingPaidId={markingPaidId}
                    daysAhead={duePaymentsWindowDays}
                    onDaysAheadChange={setDuePaymentsWindowDays}
                    hasAccess={accessPermissions.has("document.due_payments")}
                  />
                </div>
              </div>
            )}

          </div>{/* end Content + right panel row */}
        </div>{/* end Main content */}

        <WorkflowEditor
          document={selectedDocument}
          open={workflowEditorOpen}
          onOpenChange={setWorkflowEditorOpen}
          onSave={handleSaveWorkflow}
        />

        <VersionHistoryModal
          open={versionModalDoc !== null}
          document={versionModalDoc}
          onClose={() => setVersionModalDoc(null)}
          onUpdated={refreshDocuments}
          darkMode={darkMode}
        />

        <ProfileDialog open={profileOpen} onOpenChange={setProfileOpen} />
        <TagEditorDialog
          open={editingTagsDoc !== null}
          document={editingTagsDoc}
          availableTags={availableTags}
          onOpenChange={(open) => {
            if (!open) setEditingTagsDoc(null);
          }}
          onSave={handleSaveDocumentTags}
          canAssignDocumentType={accessPermissions.has("document.update")}
          darkMode={darkMode}
        />

        <PDFAnnotationModal
          open={pdfAnnotationDoc !== null}
          document={pdfAnnotationDoc}
          onClose={() => setPdfAnnotationDoc(null)}
          onVersionSaved={refreshDocuments}
          darkMode={darkMode}
          availableTags={availableTags}
          onSaveTags={pdfAnnotationDoc
            ? (payload) => handleSaveDocumentTags(payload, pdfAnnotationDoc)
            : undefined
          }
        />
        <Toaster />
      </div>
    </DndProvider>
  );
}

export default function App() {
  return (
    <SelectionProvider>
      <AppInner />
    </SelectionProvider>
  );
}
