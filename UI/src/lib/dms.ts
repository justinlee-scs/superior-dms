// File: dms.ts
import { API_BASE_URL, apiFetch } from "./api";

export function listDocuments(query?: string) {
  const q = query?.trim();
  const suffix = q ? `?q=${encodeURIComponent(q)}` : "";
  return apiFetch(`/documents/${suffix}`);
}

export function getDocument(id: string) {
  return apiFetch(`/documents/${id}`);
}

export function getDocumentOutput(id: string) {
  return apiFetch<DocumentVersionResponse>(`/documents/${id}/output`);
}

export type DocumentVersionResponse = {
  id: string;
  document_id: string;
  processing_status: string;
  extracted_text: string | null;
  classification: string | null;
  confidence: number | null;
  ocr_raw_confidence: number | null;
  ocr_engine: string | null;
  ocr_model_version: string | null;
  ocr_latency_ms: number | null;
  tags: string[];
  layout_json: Record<string, unknown> | null;
  created_at: string;
  due_date: string | null;
  page_count: number | null;
};

export type DocumentVersion = {
  id: string;
  document_id: string;
  version_number: number;
  is_current: boolean;
  processing_status: string;
  classification: string | null;
  confidence: number | null;
  author: string;
  created_at: string;
  size_bytes: number;
  due_date?: string | null;
};

export type DuePaymentItem = {
  document_id: string;
  version_id: string;
  filename: string;
  due_date: string;
};

export function updatePaymentStatus(documentId: string, paid: boolean) {
  return apiFetch<{ document_id: string; paid: boolean }>(`/documents/${documentId}/payment-status`, {
    method: "PATCH",
    body: JSON.stringify({ paid }),
  });
}

export async function previewCorrectionDocument(documentVersionId: string): Promise<Blob> {
  const token = sessionStorage.getItem("access_token");
  const response = await fetch(`${API_BASE_URL}/correction-queue/${documentVersionId}/preview`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (response.status === 401) {
    sessionStorage.removeItem("access_token");
    window.location.reload();
    throw new Error("Unauthorized");
  }
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || "Could not load document preview");
  }
  return response.blob();
}

export function startManualCorrection(documentId: string) {
  return apiFetch<{ document_version_id: string; status: string }>(
    `/correction-queue/documents/${documentId}/manual`,
    { method: "POST" },
  );
}

export type WorkspaceUpdateResponse = {
  id: string;
  in_workspace: boolean;
};

export type ProjectMoveResponse = {
  document_id: string;
  version_id: string;
  project_tag: string;
  tags: string[];
};

export type WorkflowUpdateResponse = {
  document_id: string;
  version_id: string;
  status: "failed" | "uploaded" | "needs review" | "reviewed";
  notes: string | null;
};

export type DocumentVersionTagsResponse = {
  document_id: string;
  version_id: string;
  tags: string[];
};

export function normalizeWorkflowStatus(status?: string | null) {
  return status ?? "uploaded";
}

export type RetrainSchedule = {
  enabled: boolean;
  timezone: string;
  hour: number;
  minute: number;
  updated_at?: string | null;
};

export function listDocumentVersions(documentId: string) {
  return apiFetch<DocumentVersion[]>(`/documents/${documentId}/versions`);
}

export function setCurrentDocumentVersion(documentId: string, versionId: string) {
  return apiFetch(`/documents/${documentId}/versions/${versionId}/set-current`, {
    method: "POST",
  });
}

export async function uploadDocumentVersion(
  documentId: string,
  file: File,
  layoutJson?: Record<string, unknown> | null,
) {
  const form = new FormData();
  form.append("file", file);
  if (layoutJson) {
    form.append("layout_json", JSON.stringify(layoutJson));
  }

  const token = sessionStorage.getItem("access_token");

  const res = await fetch(
    `${import.meta.env.VITE_API_BASE_URL}/documents/${documentId}/versions`,
    {
      method: "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: form,
    }
  );

  if (res.status === 401) {
    sessionStorage.removeItem("access_token");
    window.location.reload();
    throw new Error("Unauthorized");
  }

  if (!res.ok) {
    let message = "Upload failed";
    try {
      const json = await res.json();
      message = json.detail ?? json.message ?? message;
    } catch {
      message = (await res.text()) || message;
    }
    throw new Error(message);
  }

  return res.json();
}

export async function downloadDocumentVersion(documentId: string, versionId: string) {
  const token = sessionStorage.getItem("access_token");
  const res = await fetch(`${import.meta.env.VITE_API_BASE_URL}/documents/${documentId}/versions/${versionId}/download`, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });

  if (res.status === 401) {
    sessionStorage.removeItem("access_token");
    window.location.reload();
    throw new Error("Unauthorized");
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || "Version download failed");
  }

  return res.blob();
}

export async function previewDocumentVersion(documentId: string, versionId: string) {
  const token = sessionStorage.getItem("access_token");
  const res = await fetch(
    `${import.meta.env.VITE_API_BASE_URL}/documents/${documentId}/versions/${versionId}/preview`,
    {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    },
  );

  if (res.status === 401) {
    sessionStorage.removeItem("access_token");
    window.location.reload();
    throw new Error("Unauthorized");
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || "Version preview failed");
  }

  return res.blob();
}

export function deleteDocumentVersion(documentId: string, versionId: string) {
  return apiFetch<void>(`/documents/${documentId}/versions/${versionId}`, {
    method: "DELETE",
  });
}

export function deleteDocument(id: string) {
  return apiFetch(`/documents/${id}`, { method: "DELETE" });
}

export function listTagPool(query?: string) {
  const q = query?.trim();
  const suffix = q ? `?q=${encodeURIComponent(q)}` : "";
  return apiFetch<{ tags: string[] }>(`/documents/tag-pool${suffix}`);
}

export function createTagPool(tag: string) {
  return apiFetch<{ tag: string }>("/documents/tag-pool", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tag }),
  });
}

export function deleteTagPool(tag: string) {
  return apiFetch<{ tag: string }>(`/documents/tag-pool/${encodeURIComponent(tag)}`, {
    method: "DELETE",
  });
}

export function replaceDocumentVersionTags(
  documentId: string,
  versionId: string,
  tags: string[],
) {
  return apiFetch<DocumentVersionTagsResponse>(
    `/documents/${documentId}/versions/${versionId}/tags`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags }),
    },
  );
}

export function addDocumentVersionTags(
  documentId: string,
  versionId: string,
  tags: string[],
) {
  return apiFetch<DocumentVersionTagsResponse>(
    `/documents/${documentId}/versions/${versionId}/tags/add`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags }),
    },
  );
}

export function removeDocumentVersionTags(
  documentId: string,
  versionId: string,
  tags: string[],
) {
  return apiFetch<DocumentVersionTagsResponse>(
    `/documents/${documentId}/versions/${versionId}/tags/remove`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags }),
    },
  );
}

export function updateDocumentDueDate(documentId: string, dueDate: string | null) {
  return apiFetch<{ due_date: string | null; tags: string[] }>(
    `/documents/${documentId}/due-date`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ due_date: dueDate }),
    },
  );
}

export async function uploadDocument(file: File) {
  const form = new FormData();
  form.append("file", file);

  const res = await fetch(`${import.meta.env.VITE_API_BASE_URL}/documents/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sessionStorage.getItem("access_token")}`,
    },
    body: form,
  });

  if (res.status === 401) {
    sessionStorage.removeItem("access_token");
    window.location.reload();
    throw new Error("Unauthorized");
  }

  if (!res.ok) {
    let message = "Upload failed";
    try {
      const json = await res.json();
      message = json.detail ?? json.message ?? message;
    } catch {
      message = (await res.text()) || message;
    }
    throw new Error(message);
  }

  return res.json();
}

export async function bulkDownloadDocuments(documentIds: string[]) {
  const token = sessionStorage.getItem("access_token");
  const res = await fetch(`${import.meta.env.VITE_API_BASE_URL}/documents/bulk-download`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ document_ids: documentIds }),
  });

  if (res.status === 401) {
    sessionStorage.removeItem("access_token");
    window.location.reload();
    throw new Error("Unauthorized");
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || "Bulk download failed");
  }

  return res.blob();
}

export function listUpcomingDuePayments(daysAhead = 30, limit?: number) {
  const params = new URLSearchParams({ days_ahead: String(daysAhead) });
  if (limit !== undefined) params.set("limit", String(limit));
  return apiFetch<DuePaymentItem[]>(`/documents/upcoming-due-payments?${params.toString()}`);
}

export function getRetrainSchedule() {
  return apiFetch<RetrainSchedule>("/admin/training/schedule");
}

export function updateRetrainSchedule(payload: {
  enabled: boolean;
  timezone: string;
  hour: number;
  minute: number;
}) {
  return apiFetch<RetrainSchedule>("/admin/training/schedule", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function reprocessDocument(documentId: string) {
  return apiFetch<{ document_id: string; status: string }>(`/processing/documents/${documentId}/reprocess`, {
    method: "POST",
  });
}

export function cancelDocumentProcessing(documentId: string) {
  return apiFetch<{ document_id: string; status: string }>(`/processing/documents/${documentId}/cancel`, {
    method: "POST",
  });
}

export function updateDocumentWorkspace(
  documentId: string,
  inWorkspace: boolean,
) {
  return apiFetch<WorkspaceUpdateResponse>(`/documents/${documentId}/workspace`, {
    method: "PUT",
    body: JSON.stringify({ in_workspace: inWorkspace }),
  });
}

export function moveDocumentProject(documentId: string, projectName: string) {
  return apiFetch<ProjectMoveResponse>(`/documents/${documentId}/project`, {
    method: "PATCH",
    body: JSON.stringify({ project_name: projectName }),
  });
}

export function updateDocumentWorkflow(
  documentId: string,
  payload: { status: "failed" | "uploaded" | "needs review" | "reviewed"; notes: string | null },
) {
  return apiFetch<WorkflowUpdateResponse>(`/documents/${documentId}/workflow`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}


export type TagCatalogItem = { id: string; name: string; kind: "label" | "document_type" };
export function listTagCatalog() {
  return apiFetch<TagCatalogItem[]>("/documents/tag-catalog");
}
export function createDocumentType(name: string) {
  return apiFetch<TagCatalogItem>("/documents/tag-catalog/document-types", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tag: name }),
  });
}
export function deleteDocumentType(tagId: string) {
  return apiFetch<void>(`/documents/tag-catalog/document-types/${tagId}`, {
    method: "DELETE",
  });
}
export function setDocumentTypeTag(documentId: string, tagId: string | null) {
  return apiFetch(`/documents/${documentId}/type`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tag_id: tagId }),
  });
}
