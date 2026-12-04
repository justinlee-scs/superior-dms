import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Check, CheckCircle2, ChevronLeft, ChevronRight, Copy, Pencil, Sparkles, XCircle } from "lucide-react";

// Adjust to your real API client (lib/api.ts / lib/dms.ts)
import { apiFetch } from "@/lib/api";
import { previewCorrectionDocument } from "@/lib/dms";
import * as pdfjsLib from "pdfjs-dist/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { formatDisplayTerm } from "@/lib/tag-display";
import { Calendar } from "@/app/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type FieldStatus = "pending" | "accepted" | "corrected" | "rejected";

interface FieldRow {
  field_name: string;
  value: unknown;
  originalValue: unknown;
  confidence: number | null;
  confidence_source: "word" | "document" | "unknown";
  low_confidence: boolean;
  status: FieldStatus;
  draftValue: string;
}

interface DocumentDetail {
  document_version_id: string;
  status: string;
  fields: {
    field_name: string;
    value: unknown;
    confidence: number | null;
    confidence_source: "word" | "document" | "unknown";
    low_confidence: boolean;
  }[];
  document_types: string[];
  document_data: Record<string, unknown>;
}

function displayValue(value: unknown): string {
  if (value == null) return "";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function dateInputValue(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    const parsedIso = new Date(year, month - 1, day);
    return parsedIso.getFullYear() === year && parsedIso.getMonth() === month - 1 && parsedIso.getDate() === day
      ? value
      : "";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateObjectValue(value: string): Date | undefined {
  const iso = dateInputValue(value);
  if (!iso) return undefined;
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day);
}

const FIELD_ORDER = [
  "document_type",
  "bill_to",
  "vendor",
  "account_number",
  "invoice_number",
  "document_date",
  "due_date",
  "gst_number",
  "grand_total",
  "payment_terms",
  "pst_number",
];

const PRIMARY_FIELD_ORDER = [
  "document_type",
  "bill_to",
  "vendor",
  "account_number",
  "invoice_number",
  "document_date",
  "due_date",
  "gst_number",
  "grand_total",
];

function orderedRows<T extends { field_name: string }>(items: T[]): T[] {
  const order = new Map(FIELD_ORDER.map((name, index) => [name, index]));
  return [...items].sort((left, right) =>
    (order.get(left.field_name) ?? FIELD_ORDER.length) -
    (order.get(right.field_name) ?? FIELD_ORDER.length),
  );
}

function orderedRecord(record: Record<string, unknown>): Record<string, unknown> {
  const entries = Object.entries(record);
  const order = new Map(FIELD_ORDER.map((name, index) => [name, index]));
  return Object.fromEntries(entries.sort(([left], [right]) =>
    (order.get(left) ?? FIELD_ORDER.length) - (order.get(right) ?? FIELD_ORDER.length),
  ));
}

function normalizeJsonDateFields(record: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...record };
  for (const name of ["document_date", "due_date"]) {
    const value = normalized[name];
    if (typeof value === "string") normalized[name] = dateInputValue(value) || value;
  }
  return orderedRecord(normalized);
}

function fieldLabel(name: string): string {
  const labels: Record<string, string> = {
    document_type: "Document Type",
    bill_to: "Bill To",
    vendor: "Vendor",
    account_number: "Account Number",
    invoice_number: "Invoice Number",
    document_date: "Document Date [YYYY-MM-DD]",
    due_date: "Due Date [YYYY-MM-DD]",
    gst_number: "GST Number",
    grand_total: "Grand Total",
  };
  return labels[name] ?? formatDisplayTerm(name);
}

function formatAccountingAmount(value: unknown): string {
  if (value == null || value === "") return "";
  const raw = String(value).trim();
  const numeric = Number(raw.replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(numeric)) return raw;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: numeric % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(numeric);
}

function displayFieldValue(fieldName: string, value: unknown): string {
  if (value == null) return "";
  if (fieldName === "grand_total") return formatAccountingAmount(value);
  if (["document_date", "due_date"].includes(fieldName) && typeof value === "string") {
    return dateInputValue(value) || value;
  }
  if (fieldName === "document_type" && typeof value === "string") return value;
  if (["vendor", "bill_to", "payment_terms", "subject"].includes(fieldName) && typeof value === "string") {
    return formatDisplayTerm(value);
  }
  return displayValue(value);
}

function canonicalDocumentType(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim();
  if (normalized.toUpperCase() === "INVOICE" || normalized.toLowerCase() === "invoice") {
    // "Invoice" alone does not tell us which side issued it. Leave the
    // dropdown unresolved so the reviewer can select incoming or outgoing.
    return "";
  }
  return normalized;
}

function confidenceColor(confidence: number | null, lowConfidence: boolean): string {
  if (confidence === null) return "text-red-400";
  if (lowConfidence) return "text-red-400";
  if (confidence >= 0.90) return "text-emerald-400";
  return "text-amber-400";
}

function confidenceBarColor(confidence: number | null, lowConfidence: boolean): string {
  if (confidence === null) return "bg-red-400";
  if (lowConfidence) return "bg-red-400";
  if (confidence >= 0.90) return "bg-emerald-400";
  return "bg-amber-400";
}

export default function CorrectionReview({
  documentVersionId,
  filename,
  documentTypeLabel,
  onSubmitted,
  onPrev,
  onNext,
  onBack,
  position,
}: {
  documentVersionId: string;
  filename: string;
  documentTypeLabel?: string;
  onSubmitted?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  onBack?: () => void;
  position?: { index: number; total: number };
}) {
  const [rows, setRows] = useState<FieldRow[]>([]);
  const [documentTypes, setDocumentTypes] = useState<string[]>([]);
  const [storedDocumentData, setStoredDocumentData] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [rightTab, setRightTab] = useState<"json" | "summary" | "database" | "preview">("json");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch<DocumentDetail>(`/correction-queue/${documentVersionId}`)
      .then((detail) => {
        if (cancelled) return;
        const documentTypes = detail.document_types.filter((type) => type.toLowerCase() !== "invoice");
        const storedData = normalizeJsonDateFields(detail.document_data);
        const extractedType = detail.fields.find((field) => field.field_name === "document_type")?.value;
        const selectedDocumentType = [storedData.document_type, documentTypeLabel, extractedType]
          .map(canonicalDocumentType)
          .find(Boolean) ?? "";
        if (selectedDocumentType && !documentTypes.includes(selectedDocumentType)) {
          documentTypes.push(selectedDocumentType);
        }
        if (selectedDocumentType) storedData.document_type = selectedDocumentType;
        else delete storedData.document_type;
        const fields = [...detail.fields];
        const typeFieldIndex = fields.findIndex((field) => field.field_name === "document_type");
        if (typeFieldIndex >= 0) {
          fields[typeFieldIndex] = {
            ...fields[typeFieldIndex],
            value: selectedDocumentType || null,
            ...(!selectedDocumentType
              ? { confidence: null, confidence_source: "unknown" as const, low_confidence: true }
              : {}),
          };
        } else if (selectedDocumentType) {
          fields.push({
            field_name: "document_type",
            value: selectedDocumentType,
            confidence: null,
            confidence_source: "unknown",
            low_confidence: true,
          });
        }
        setRows(
          orderedRows(fields).map((f) => ({
            ...f,
            originalValue: f.value,
            status: "pending",
            draftValue: displayFieldValue(f.field_name, f.value),
          }))
        );
        setDocumentTypes(documentTypes);
        setStoredDocumentData(storedData);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [documentVersionId]);

  useEffect(() => {
    if (rightTab !== "preview") return;
    let cancelled = false;
    let objectUrl: string | null = null;
    setPreviewUrl(null);
    setPreviewError(null);
    setPreviewLoading(true);
    previewCorrectionDocument(documentVersionId)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(objectUrl);
      })
      .catch((previewFailure) => {
        if (!cancelled) setPreviewError(previewFailure instanceof Error ? previewFailure.message : "Could not load preview");
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [documentVersionId, rightTab]);

  const resolvedCount = rows.filter((r) => r.status !== "pending").length;
  const correctedCount = rows.filter((r) => r.status === "corrected").length;
  const rejectedCount = rows.filter((r) => r.status === "rejected").length;
  const lowConfidencePendingCount = rows.filter((r) => r.low_confidence && r.status === "pending").length;
  const documentConfidenceFallbackCount = rows.filter((r) => r.confidence_source === "document").length;
  const percentComplete = rows.length ? Math.round((resolvedCount / rows.length) * 100) : 0;
  const canSubmit = rows.length > 0 && resolvedCount === rows.length;

  const jsonPreview = useMemo(() => {
    const obj: Record<string, unknown> = {};
    for (const r of orderedRows(rows)) {
      if (r.status === "rejected") {
        obj[r.field_name] = null;
      } else if (r.status !== "corrected") {
        obj[r.field_name] = Object.prototype.hasOwnProperty.call(storedDocumentData, r.field_name)
          ? storedDocumentData[r.field_name]
          : ["document_date", "due_date"].includes(r.field_name) && typeof r.originalValue === "string"
            ? dateInputValue(r.originalValue) || r.originalValue
            : r.originalValue;
      } else if (r.originalValue !== null && typeof r.originalValue === "object") {
        try {
          obj[r.field_name] = JSON.parse(r.draftValue);
        } catch {
          obj[r.field_name] = r.draftValue;
        }
      } else {
        obj[r.field_name] = r.draftValue;
      }
    }
    for (const [fieldName, value] of Object.entries(storedDocumentData)) {
      if (!Object.prototype.hasOwnProperty.call(obj, fieldName)) obj[fieldName] = value;
    }
    return orderedRecord(obj);
  }, [rows, storedDocumentData]);

  function updateRow(fieldName: string, patch: Partial<FieldRow>) {
    setRows((prev) => prev.map((r) => (r.field_name === fieldName ? { ...r, ...patch } : r)));
  }

  function acceptField(fieldName: string) {
    const row = rows.find((item) => item.field_name === fieldName);
    updateRow(fieldName, {
      status: "accepted",
      draftValue: row ? displayFieldValue(row.field_name, row.originalValue) : "",
    });
  }

  function editField(fieldName: string, value: string) {
    updateRow(fieldName, { draftValue: value, status: "corrected" });
  }

  function acceptAll() {
    // Deliberately skips low-confidence fields still pending - those
    // need individual review, matching the zero-tolerance requirement.
    // Accept All is a convenience for the already-confident majority,
    // not a way to bulk-dismiss flagged fields.
    setRows((prev) =>
      prev.map((r) =>
        r.status === "pending" && !r.low_confidence ? { ...r, status: "accepted" } : r
      )
    );
  }

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const fields = rows.map((r) => {
        let value: unknown = r.draftValue;
        if (r.originalValue !== null && typeof r.originalValue === "object" && r.status === "corrected") {
          try {
            value = JSON.parse(r.draftValue);
          } catch {
            throw new Error(`${fieldLabel(r.field_name)} must contain valid JSON`);
          }
        }
        return {
          field_name: r.field_name,
          value_corrected: r.status === "rejected" ? null : value,
          action: r.status === "pending" ? "accepted" : r.status,
        };
      });
      await apiFetch(`/correction-queue/${documentVersionId}/submit`, {
        method: "POST",
        body: JSON.stringify({ fields }),
      });
      onSubmitted?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setSubmitting(false);
    }
  }

  const primaryRows = orderedRows(rows.filter((row) => PRIMARY_FIELD_ORDER.includes(row.field_name)));
  const otherRows = orderedRows(rows.filter((row) => !PRIMARY_FIELD_ORDER.includes(row.field_name)));

  if (loading) {
    return <div className="p-8 text-sm text-slate-400">Loading document…</div>;
  }

  return (
    <div className="flex h-full flex-col bg-[#0b0f1a] text-slate-200">
      {/* Top bar */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2 text-sm">
          <button onClick={onBack} className="text-slate-400 hover:text-slate-200">
            <ChevronLeft className="inline h-4 w-4" /> Documents
          </button>
          <Sparkles className="h-4 w-4 text-indigo-400" />
          <span className="font-medium text-slate-100">{filename}</span>
          {documentTypeLabel && (
            <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-xs text-indigo-300">
              {formatDisplayTerm(documentTypeLabel)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
      <button
            onClick={onPrev}
            disabled={!onPrev}
            className="text-slate-500 hover:text-slate-300 disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-xs text-slate-500">
            {position ? `${position.index + 1} / ${position.total}` : ""}
          </span>
          <button
            onClick={onNext}
            disabled={!onNext}
            className="text-slate-500 hover:text-slate-300 disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            onClick={acceptAll}
            className="rounded bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Accept All
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit || submitting}
            className="flex items-center gap-1.5 rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Submit Corrections
          </button>
        </div>
      </div>

      {/* Status strip */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2 text-xs text-slate-400">
        <span>
          {resolvedCount} of {rows.length} fields resolved · {correctedCount} corrected · {rejectedCount} rejected
        </span>
        <span className="font-medium text-indigo-300">{percentComplete}% complete</span>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Fields column */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          <div className="space-y-2">
            {primaryRows.map((row) => <FieldCard key={row.field_name} row={row} documentTypes={documentTypes} onAccept={acceptField} onEdit={editField} />)}
          </div>
          {otherRows.length > 0 && (
            <div className="mt-6 space-y-2">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Other Fields</div>
              {otherRows.map((row) => <FieldCard key={row.field_name} row={row} documentTypes={documentTypes} onAccept={acceptField} onEdit={editField} />)}
            </div>
          )}
        </div>

        {/* JSON / Summary panel */}
        <div className="w-96 min-w-0 overflow-y-auto border-l border-slate-800 px-4 py-4">
          <div className="mb-3 flex min-w-0 items-center gap-2">
            <div className="flex min-w-0 flex-1 flex-nowrap items-center justify-between gap-0.5 overflow-x-auto rounded bg-slate-900 p-0.5 text-xs">
              <button
                onClick={() => setRightTab("json")}
                className={`shrink-0 rounded px-1.5 py-1 ${rightTab === "json" ? "bg-slate-700 text-slate-100" : "text-slate-400"}`}
              >
                {"</>"} JSON
              </button>
              <button
                onClick={() => setRightTab("database")}
                className={`shrink-0 rounded px-1.5 py-1 ${rightTab === "database" ? "bg-slate-700 text-slate-100" : "text-slate-400"}`}
              >
                Stored
              </button>
              <button
                onClick={() => setRightTab("summary")}
                className={`shrink-0 rounded px-1.5 py-1 ${rightTab === "summary" ? "bg-slate-700 text-slate-100" : "text-slate-400"}`}
              >
                Summary
              </button>
              <button
                onClick={() => setRightTab("preview")}
                aria-pressed={rightTab === "preview"}
                className={`shrink-0 rounded px-1.5 py-1 ${rightTab === "preview" ? "bg-slate-700 text-slate-100" : "text-slate-400"}`}
              >
                Preview
              </button>
            </div>
            {rightTab !== "preview" && <button
              onClick={() => navigator.clipboard.writeText(JSON.stringify(rightTab === "database" ? storedDocumentData : jsonPreview, null, 2))}
              aria-label="Copy displayed data"
              title="Copy displayed data"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-slate-800 hover:text-slate-300"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>}
          </div>

          {rightTab === "preview" ? (
            <div className="flex min-h-[65vh] items-center justify-center overflow-hidden rounded border border-slate-800 bg-slate-950">
              {previewLoading ? (
                <span className="text-xs text-slate-400">Loading document preview…</span>
              ) : previewError ? (
                <span role="alert" className="px-4 text-center text-xs text-red-300">{previewError}</span>
              ) : previewUrl ? (
                filename.toLowerCase().endsWith(".pdf")
                  ? <InlinePdfPreview url={previewUrl} filename={filename} />
                  : <iframe title={`Preview of ${filename}`} src={previewUrl} className="h-[65vh] w-full bg-white" />
              ) : (
                <span className="text-xs text-slate-400">Preview unavailable.</span>
              )}
            </div>
          ) : rightTab === "database" ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs text-slate-300">
              {JSON.stringify(storedDocumentData, null, 2)}
            </pre>
          ) : Object.keys(jsonPreview).length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center text-center text-xs text-slate-500">
              <div className="mb-2 text-2xl">📄</div>
              No extracted JSON fields are stored for this version
            </div>
          ) : rightTab === "json" ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs text-slate-300">
              {JSON.stringify(jsonPreview, null, 2)}
            </pre>
          ) : (
            <ul className="space-y-1 text-xs text-slate-300">
          {Object.entries(jsonPreview).map(([k, v]) => (
                <li key={k}>
                  <span className="text-slate-500">{fieldLabel(k)}:</span> {v == null ? "—" : k === "document_type" && typeof v === "string" ? formatDisplayTerm(v) : displayFieldValue(k, v)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Bottom warning */}
      {lowConfidencePendingCount > 0 && (
        <div className="border-t border-amber-900/50 bg-amber-950/30 px-4 py-2 text-xs text-amber-300">
          ⚠ {lowConfidencePendingCount} low-confidence field{lowConfidencePendingCount === 1 ? "" : "s"} need review before submitting
        </div>
      )}
      {documentConfidenceFallbackCount > 0 && (
        <div className="border-t border-slate-800 px-4 py-2 text-xs text-slate-400">
          * These confidence scores use the overall OCR score because field-level word evidence was not saved. Reprocess the document to calculate field-level confidence.
        </div>
      )}
      {error && (
        <div className="border-t border-red-900/50 bg-red-950/30 px-4 py-2 text-xs text-red-300">{error}</div>
      )}
    </div>
  );
}

function InlinePdfPreview({ url, filename }: { url: string; filename: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const renderTasks: { cancel: () => void }[] = [];
    const loadingTask = pdfjsLib.getDocument(url);
    setError(null);

    loadingTask.promise.then(async (pdf) => {
      const container = containerRef.current;
      if (!container || cancelled) return;
      container.replaceChildren();
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        if (cancelled) return;
        const page = await pdf.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(1.5, Math.max(0.35, (container.clientWidth - 16) / baseViewport.width));
        const viewport = page.getViewport({ scale });
        const pixelRatio = window.devicePixelRatio || 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width * pixelRatio);
        canvas.height = Math.floor(viewport.height * pixelRatio);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.maxWidth = "100%";
        canvas.style.height = "auto";
        canvas.className = "mb-3 bg-white shadow";
        container.appendChild(canvas);
        const context = canvas.getContext("2d");
        if (!context) continue;
        const renderTask = page.render({
          canvas,
          canvasContext: context,
          viewport: page.getViewport({ scale: scale * pixelRatio }),
        });
        renderTasks.push(renderTask);
        await renderTask.promise;
      }
    }).catch((renderError: unknown) => {
      if (!cancelled) setError(renderError instanceof Error ? renderError.message : "Could not render this PDF");
    });

    return () => {
      cancelled = true;
      renderTasks.forEach((task) => task.cancel());
      void loadingTask.destroy().catch(() => undefined);
      containerRef.current?.replaceChildren();
    };
  }, [url]);

  return error
    ? <div role="alert" className="p-4 text-xs text-red-700">{filename}: {error}</div>
    : <div ref={containerRef} aria-label={`PDF preview of ${filename}`} className="h-[65vh] w-full overflow-auto bg-slate-200 p-2" />;
}

function FieldCard({
  row,
  documentTypes,
  onAccept,
  onEdit,
}: {
  row: FieldRow;
  documentTypes: string[];
  onAccept: (fieldName: string) => void;
  onEdit: (fieldName: string, value: string) => void;
}) {
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [totalFocused, setTotalFocused] = useState(false);
  const resolvedGreen = row.status === "accepted" || row.status === "corrected";
  const barColor = resolvedGreen
    ? "bg-emerald-700"
    : row.status === "rejected"
      ? "bg-red-700"
      : confidenceBarColor(row.confidence, row.low_confidence);
  const textColor = confidenceColor(row.confidence, row.low_confidence);
  const visibleValue = row.status === "accepted"
    ? displayFieldValue(row.field_name, row.originalValue)
    : row.draftValue;
  const controlClass = "mt-1 block min-h-10 w-full box-border rounded border border-slate-700 bg-slate-800 px-3 py-2 text-left font-mono text-sm text-slate-100 outline-none focus:ring-1 focus:ring-indigo-400";
  const statusLabel =
    row.status === "pending" ? "Pending" : row.status === "accepted" ? "Accepted" : row.status === "corrected" ? "Corrected" : "Rejected";
  const statusColor =
    row.status === "pending"
      ? "bg-slate-800 text-slate-400"
      : row.status === "rejected"
      ? "bg-red-900/40 text-red-300"
      : "bg-emerald-900/40 text-emerald-300";

  return (
    <div className={`relative rounded-lg border border-slate-800 bg-slate-900/60 py-3 pl-4 pr-3`}>
      <span className={`absolute left-0 top-0 h-full w-1 rounded-l-lg ${barColor}`} />
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          {row.confidence !== null && (
            <span
              title={row.confidence_source === "document" ? "Overall OCR confidence; field-level OCR evidence is unavailable until this document is reprocessed." : undefined}
              className={`font-mono ${textColor}`}
            >
              {Math.round(row.confidence * 100)}%{row.confidence_source === "document" ? "*" : ""}
            </span>
          )}
          <span>{fieldLabel(row.field_name)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded px-2 py-0.5 text-[10px] font-medium ${statusColor}`}>{statusLabel}</span>
          {row.status === "pending" ? (
            <button
              onClick={() => onAccept(row.field_name)}
              aria-label={`Accept ${fieldLabel(row.field_name)} as correct`}
              title="Accept as correct"
              className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-emerald-400"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          ) : row.status === "accepted" ? (
            <CheckCircle2 aria-label="Accepted as correct" title="Accepted as correct" className="h-4 w-4 text-emerald-400" />
          ) : row.status === "corrected" ? (
            <Pencil aria-label="Manually corrected" title="Manually corrected" className="h-4 w-4 text-sky-300" />
          ) : (
            <XCircle aria-label="Rejected" title="Rejected" className="h-4 w-4 text-red-400" />
          )}
        </div>
      </div>
      {row.field_name === "document_type" ? (
        <select
          value={visibleValue}
          onChange={(e) => onEdit(row.field_name, e.target.value)}
          disabled={row.status === "accepted"}
          className={controlClass}
        >
          <option value="">No Document Type</option>
          {documentTypes.map((type) => <option key={type} value={type}>{formatDisplayTerm(type)}</option>)}
        </select>
      ) : row.field_name === "due_date" || row.field_name === "document_date" ? (
        <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
          <div className="mt-1 flex w-full overflow-hidden rounded border border-slate-700 bg-slate-800 focus-within:ring-1 focus-within:ring-indigo-400">
            <input
              type="text"
              aria-label={fieldLabel(row.field_name)}
              placeholder="YYYY-MM-DD"
              value={dateInputValue(visibleValue)}
              readOnly
              disabled={row.status === "accepted"}
              className="block min-h-10 min-w-0 flex-1 bg-transparent px-3 py-2 text-left font-mono text-sm text-slate-100 outline-none disabled:opacity-60"
            />
            {row.status !== "accepted" && (
              <PopoverTrigger asChild>
                <button type="button" aria-label={`Choose ${fieldLabel(row.field_name)}`} className="flex min-h-10 shrink-0 items-center border-l border-slate-700 bg-slate-800 px-3 text-slate-300 hover:bg-slate-700">
                  <CalendarDays className="h-4 w-4" />
                </button>
              </PopoverTrigger>
            )}
          </div>
          <PopoverContent align="start" className="w-auto border-slate-700 bg-slate-900 p-2 text-slate-100">
            <Calendar
              mode="single"
              selected={dateObjectValue(visibleValue)}
              onSelect={(date) => {
                onEdit(row.field_name, date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : "");
                setDatePickerOpen(false);
              }}
              captionLayout="dropdown"
              fromYear={1970}
              toYear={new Date().getFullYear() + 10}
              className="rounded-md bg-slate-900 text-slate-200"
            />
          </PopoverContent>
        </Popover>
      ) : row.originalValue !== null && typeof row.originalValue === "object" ? (
        <textarea
          value={visibleValue}
          disabled={row.status === "accepted"}
          onChange={(e) => onEdit(row.field_name, e.target.value)}
          rows={4}
          className={`${controlClass} h-auto min-h-24 text-xs`}
        />
      ) : row.field_name === "grand_total" ? (
        <input
          value={totalFocused ? visibleValue.replace(/[$,\s]/g, "") : formatAccountingAmount(visibleValue)}
          disabled={row.status === "accepted"}
          onFocus={() => setTotalFocused(true)}
          onBlur={() => setTotalFocused(false)}
          onChange={(e) => onEdit(row.field_name, e.target.value.replace(/[$,\s]/g, ""))}
          className={controlClass}
        />
      ) : (
        <input
          value={visibleValue}
          disabled={row.status === "accepted"}
          onChange={(e) => onEdit(row.field_name, e.target.value)}
          className={controlClass}
        />
      )}
    </div>
  );
}
