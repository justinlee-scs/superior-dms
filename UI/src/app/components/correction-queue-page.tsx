import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { toast } from "sonner";
import CorrectionReview from "@/app/components/correction-review";
import { Button } from "@/app/components/ui/button";
import { apiFetch } from "@/lib/api";

interface QueueItem {
  id: string;
  document_version_id: string;
  status: string;
  created_at: string;
  low_confidence_field_count: number;
  total_field_count: number;
  filename: string;
  document_type: string | null;
}

export default function CorrectionQueuePage({
  darkMode,
  onDocumentChanged,
  focusVersionId,
  onFocusHandled,
}: {
  darkMode: boolean;
  onDocumentChanged?: () => void;
  focusVersionId?: string | null;
  onFocusHandled?: () => void;
}) {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [undoVersionId, setUndoVersionId] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);

  const refreshQueue = () => {
    setLoading(true);
    return apiFetch<QueueItem[]>("/correction-queue")
      .then((items) => {
        setQueue(items);
        return items;
      })
      .finally(() => setLoading(false));
  };

  const undoCorrection = async () => {
    if (!undoVersionId || undoing) return;
    setUndoing(true);
    try {
      await apiFetch(`/correction-queue/${undoVersionId}/undo`, { method: "POST" });
      setUndoVersionId(null);
      onDocumentChanged?.();
      const items = await refreshQueue();
      const restoredIndex = items.findIndex((item) => item.document_version_id === undoVersionId);
      setIndex(restoredIndex >= 0 ? restoredIndex : 0);
      toast.success("Correction undone and returned to the queue");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not undo correction");
    } finally {
      setUndoing(false);
    }
  };

  const undoBanner = undoVersionId ? (
    <div className={`mb-4 flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm ${darkMode ? "border-slate-700 bg-slate-900 text-slate-200" : "border-slate-200 bg-white text-slate-700"}`}>
      <span>Correction accepted.</span>
      <Button type="button" variant="outline" size="sm" onClick={() => void undoCorrection()} disabled={undoing}>
        <Undo2 className="mr-1.5 h-4 w-4" />{undoing ? "Undoing…" : "Undo"}
      </Button>
    </div>
  ) : null;

  useEffect(() => {
    refreshQueue();
  }, []);

  useEffect(() => {
    if (!focusVersionId || loading) return;
    const requestedIndex = queue.findIndex((item) => item.document_version_id === focusVersionId);
    if (requestedIndex >= 0) {
      setIndex(requestedIndex);
      onFocusHandled?.();
    }
  }, [focusVersionId, loading, onFocusHandled, queue]);

  if (loading) {
    return <div className="p-8 text-sm text-gray-500">{undoBanner}Loading correction queue…</div>;
  }

  if (queue.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
        {undoBanner}
        <div className="text-3xl">✅</div>
        <p className={darkMode ? "text-gray-300" : "text-gray-600"}>
          Nothing needs review right now.
        </p>
      </div>
    );
  }

  const current = queue[index];

  return (
    <div className="h-full">
      {undoBanner}
      <CorrectionReview
        key={current.document_version_id}
        documentVersionId={current.document_version_id}
        filename={current.filename}
        documentTypeLabel={current.document_type ?? undefined}
        position={{ index, total: queue.length }}
        onPrev={index > 0 ? () => setIndex((i) => i - 1) : undefined}
        onNext={index < queue.length - 1 ? () => setIndex((i) => i + 1) : undefined}
        onSubmitted={() => {
          setUndoVersionId(current.document_version_id);
          onDocumentChanged?.();
          refreshQueue().then((items) => {
            setIndex((i) => Math.min(i, Math.max(0, items.length - 1)));
          });
        }}
      />
    </div>
  );
}
