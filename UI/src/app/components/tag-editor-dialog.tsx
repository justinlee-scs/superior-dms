import { useEffect, useMemo, useState } from "react";
import { listTagCatalog, type TagCatalogItem } from "@/lib/dms";
import { formatDisplayTerm, tagsForDisplay } from "@/lib/tag-display";

import { Badge } from "@/app/components/ui/badge";
import { Button } from "@/app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";
import { Calendar } from "@/app/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { CalendarDays } from "lucide-react";
import { toast } from "sonner";

import type { Document } from "@/app/components/document-card";

function dateObject(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function isValidIsoDate(value: string): boolean {
  const parsed = dateObject(value);
  if (!parsed) return false;
  const normalized = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
  return normalized === value;
}

interface TagEditorDialogProps {
  open: boolean;
  document: Document | null;
  availableTags: string[];
  onOpenChange: (open: boolean) => void;
  onSave: (payload: { tags: string[]; dueDate: string | null; documentTypeTagId: string | null }) => Promise<void> | void;
  darkMode?: boolean;
  canAssignDocumentType?: boolean;
}

export function TagEditorDialog({
  open,
  document,
  availableTags,
  onOpenChange,
  onSave,
  darkMode,
  canAssignDocumentType = false,
}: TagEditorDialogProps) {
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<TagCatalogItem[]>([]);
  const [documentTypeTagId, setDocumentTypeTagId] = useState("");
  const [newTag, setNewTag] = useState("");
  const [searchTag, setSearchTag] = useState("");
  const [dueDate, setDueDate] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedTags(tagsForDisplay(document?.tags ?? []));
    setDocumentTypeTagId(document?.documentTypeTagId ?? "");
    listTagCatalog().then(setCatalog).catch(() => setCatalog([]));
    setNewTag("");
    setSearchTag("");
    setDueDate(document?.dueDate ?? "");
    setSaveError(null);
  }, [open, document]);

  const labelTags = useMemo(() => catalog.filter((tag) => tag.kind === "label").map((tag) => tag.name), [catalog]);
  const typeTags = useMemo(() => catalog.filter((tag) => tag.kind === "document_type"), [catalog]);
  const visiblePool = useMemo(() => {
    const pool = tagsForDisplay(labelTags.length ? labelTags : availableTags);
    if (!searchTag.trim()) return pool;
    const q = searchTag.trim().toLowerCase();
    return pool.filter((tag) =>
      tag.toLowerCase().includes(q) || formatDisplayTerm(tag).toLowerCase().includes(q),
    );
  }, [availableTags, labelTags, searchTag]);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  };

  const addNewTag = () => {
    const normalized = newTag.trim().toLowerCase().replace(/\s+/g, "_");
    if (!normalized) return;
    setSelectedTags((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]));
    setNewTag("");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`sm:max-w-2xl ${darkMode ? "bg-gray-900 text-white border-gray-700" : ""}`}>
        <DialogHeader>
          <DialogTitle className={darkMode ? "text-white" : ""}>Document Details</DialogTitle>
          <DialogDescription className={darkMode ? "text-gray-400" : ""}>
            {document ? `Update tags and due date for ${document.name}` : "Update details"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <p className={`text-sm font-medium ${darkMode ? "text-gray-300" : ""}`}>Due Date [YYYY-MM-DD]</p>
            <div className={`flex w-full overflow-hidden rounded-md border ${darkMode ? "border-gray-700 bg-gray-800" : "border-gray-200 bg-white"}`}>
              <Input
                type="text"
                inputMode="numeric"
                placeholder="YYYY-MM-DD"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                aria-label="Due date in YYYY-MM-DD format"
                className={`min-w-0 flex-1 rounded-none border-0 bg-transparent shadow-none focus-visible:ring-0 ${darkMode ? "text-white" : ""}`}
              />
              <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
                <PopoverTrigger asChild>
                  <button type="button" aria-label="Choose due date" className={`flex shrink-0 items-center border-l px-3 ${darkMode ? "border-gray-700 text-gray-200 hover:bg-gray-700" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>
                    <CalendarDays className="h-4 w-4" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className={darkMode ? "w-auto border-gray-700 bg-gray-900 p-2 text-gray-100" : "w-auto p-2"}>
                  <Calendar
                    mode="single"
                    selected={dateObject(dueDate)}
                    onSelect={(date) => {
                      setDueDate(date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : "");
                      setDatePickerOpen(false);
                    }}
                    captionLayout="dropdown"
                    fromYear={1970}
                    toYear={new Date().getFullYear() + 10}
                    className={darkMode ? "rounded-md bg-gray-900 text-gray-100" : ""}
                  />
                </PopoverContent>
              </Popover>
            </div>
            {dueDate && !isValidIsoDate(dueDate) && <p role="alert" className="text-xs text-red-500">Use a valid date in YYYY-MM-DD format.</p>}
          </div>

          <div className="space-y-2">
            <p className={`text-sm font-medium ${darkMode ? "text-gray-300" : ""}`}>Document Type</p>
            <select disabled={!canAssignDocumentType} value={documentTypeTagId} onChange={(event) => setDocumentTypeTagId(event.target.value)} className={`h-10 w-full rounded-md border px-3 ${darkMode ? "bg-gray-800 border-gray-700 text-white" : "bg-white"}`}>
              <option value="">No document type</option>
              {typeTags.map((tag) => <option key={tag.id} value={tag.id}>{formatDisplayTerm(tag.name)}</option>)}
            </select>
          </div>

          <div className="space-y-2">
            <p className={`text-sm font-medium ${darkMode ? "text-gray-300" : ""}`}>Find labels</p>
            <Input
              value={searchTag}
              onChange={(e) => setSearchTag(e.target.value)}
              placeholder="Search existing tags..."
              className={darkMode ? "bg-gray-800 border-gray-700 text-white placeholder:text-gray-500" : ""}
            />
          </div>

          <div className="space-y-2">
            <p className={`text-sm font-medium ${darkMode ? "text-gray-300" : ""}`}>Existing pool</p>
            <div className={`max-h-44 overflow-auto rounded-md border p-2 ${darkMode ? "border-gray-700 bg-gray-800" : ""}`}>
              <div className="flex flex-wrap gap-2">
                {visiblePool.map((tag) => {
                  const selected = selectedTags.includes(tag);
                  return (
                    <Badge
                      key={tag}
                      variant={selected ? "default" : "outline"}
                      className={`cursor-pointer ${!selected && darkMode ? "border-gray-500 text-gray-300" : ""}`}
                      onClick={() => toggleTag(tag)}
                    >
                      {formatDisplayTerm(tag)}
                    </Badge>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <p className={`text-sm font-medium ${darkMode ? "text-gray-300" : ""}`}>Create and add a new label</p>
            <div className="flex gap-2">
              <Input
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                placeholder="e.g. project:apollo"
                className={darkMode ? "bg-gray-800 border-gray-700 text-white placeholder:text-gray-500" : ""}
              />
              <Button type="button" variant="outline" onClick={addNewTag} disabled={!newTag.trim()}
                className={darkMode ? "border-gray-600 text-gray-300 hover:bg-gray-700" : ""}
              >
                Add
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <p className={`text-sm font-medium ${darkMode ? "text-gray-300" : ""}`}>Selected for this document</p>
            <div className={`rounded-md border p-2 min-h-12 ${darkMode ? "border-gray-700 bg-gray-800" : ""}`}>
              <div className="flex flex-wrap gap-2">
                {tagsForDisplay(selectedTags).map((tag) => (
                    <Badge key={tag}>{formatDisplayTerm(tag)}</Badge>
                ))}
              </div>
            </div>
          </div>
        </div>

        {saveError && <p role="alert" className="text-sm text-red-600">{saveError}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}
            className={darkMode ? "text-gray-300 hover:bg-gray-700" : ""}
          >
            Cancel
          </Button>
          <Button
              disabled={saving || Boolean(dueDate && !isValidIsoDate(dueDate))}
            onClick={async () => {
              setSaving(true);
              setSaveError(null);
              try {
                await onSave({ tags: selectedTags, dueDate: dueDate || null, documentTypeTagId: documentTypeTagId || null });
                onOpenChange(false);
              } catch (error) {
                const message = error instanceof Error ? error.message : "Could not save document details";
                setSaveError(message);
                toast.error(message);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Saving..." : "Save Details"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
