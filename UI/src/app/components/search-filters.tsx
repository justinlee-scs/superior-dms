import { useId, useMemo, useState } from "react";
import { Search, Calendar, User, Tag, X, ToggleLeft, ToggleRight, Plus, Trash2, ChevronDown, ChevronRight, FileText } from "lucide-react";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import { Badge } from "@/app/components/ui/badge";
import { Button } from "@/app/components/ui/button";
import { Calendar as CalendarComponent } from "@/app/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { format } from "date-fns";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/app/components/ui/select";
import { cn } from "@/app/components/ui/utils";
import { formatDisplayTerm } from "@/lib/tag-display";

export interface FilterState {
  searchText: string;
  selectedTags: string[];
  selectedDocumentTypes: string[];
  author: string;
  dateRange: string;
  startDate?: Date;
  endDate?: Date;
  tagMatchMode?: "any" | "all"; // New: tag matching mode
  showUnreliableData?: boolean;
  recentlyCorrectedOnly?: boolean;
}

interface SearchFiltersProps {
  filters: FilterState;
  onFiltersChange: (filters: FilterState) => void;
  availableTags: string[];
  availableDocumentTypes: string[];
  availableAuthors: string[];
  onCreateTag?: (tag: string) => Promise<void> | void;
  onDeleteTagFromPool?: (tag: string) => Promise<void> | void;
  canDeleteTagFromPool?: boolean;
  onCreateDocumentType?: (type: string) => Promise<void> | void;
  onDeleteDocumentType?: (type: string) => Promise<void> | void;
  canCreateDocumentType?: boolean;
  canDeleteDocumentType?: boolean;
  darkMode?: boolean; // New: dark mode prop
  className?: string;
  variant?: "sidebar" | "drawer";
  headerAction?: React.ReactNode;
}

export function SearchFilters({
  filters,
  onFiltersChange,
  availableTags,
  availableDocumentTypes,
  availableAuthors,
  onCreateTag,
  onDeleteTagFromPool,
  canDeleteTagFromPool,
  onCreateDocumentType,
  onDeleteDocumentType,
  canCreateDocumentType,
  canDeleteDocumentType,
  darkMode,
  className,
  variant = "sidebar",
  headerAction,
}: SearchFiltersProps) {
  const filterId = useId();
  const tagContentId = `${filterId}-tag-filter-content`;
  const typeContentId = `${filterId}-document-type-filter-content`;
  const [tagSearchText, setTagSearchText] = useState("");
  const [newTagText, setNewTagText] = useState("");
  const [authorSearchText, setAuthorSearchText] = useState("");
  const [tagDeleteMode, setTagDeleteMode] = useState(false);
  const [tagsExpanded, setTagsExpanded] = useState(true);
  const [typesExpanded, setTypesExpanded] = useState(true);
  const [typesManageMode, setTypesManageMode] = useState(false);
  const [newTypeText, setNewTypeText] = useState("");
  const [typeSearchText, setTypeSearchText] = useState("");

  const updateFilter = (key: keyof FilterState, value: any) => {
    onFiltersChange({ ...filters, [key]: value });
  };

  const filteredAvailableTags = useMemo(() => {
    if (!tagSearchText.trim()) return availableTags;
    const q = tagSearchText.trim().toLowerCase();
    return availableTags.filter((tag) =>
      tag.toLowerCase().includes(q) || formatDisplayTerm(tag).toLowerCase().includes(q),
    );
  }, [availableTags, tagSearchText]);

  const filteredAvailableDocumentTypes = useMemo(() => {
    const query = typeSearchText.trim().toLowerCase();
    return query
      ? availableDocumentTypes.filter((type) =>
        type.toLowerCase().includes(query) || formatDisplayTerm(type).toLowerCase().includes(query),
      )
      : availableDocumentTypes;
  }, [availableDocumentTypes, typeSearchText]);

  const filteredAvailableAuthors = useMemo(() => {
    if (!authorSearchText.trim()) return availableAuthors;
    const q = authorSearchText.trim().toLowerCase();
    return availableAuthors.filter((author) => author.toLowerCase().includes(q));
  }, [availableAuthors, authorSearchText]);

  const toggleTag = (tag: string) => {
    const newTags = filters.selectedTags.includes(tag)
      ? filters.selectedTags.filter((t) => t !== tag)
      : [...filters.selectedTags, tag];
    updateFilter("selectedTags", newTags);
  };

  const clearFilters = () => {
    onFiltersChange({
      searchText: "",
      selectedTags: [],
      selectedDocumentTypes: [],
      author: "",
      dateRange: "",
      startDate: undefined,
      endDate: undefined,
      tagMatchMode: "any", // Reset to default
      showUnreliableData: false,
      recentlyCorrectedOnly: false,
    });
  };

  const hasActiveFilters =
    filters.searchText ||
    filters.selectedTags.length > 0 ||
    filters.selectedDocumentTypes.length > 0 ||
    filters.author ||
    filters.dateRange ||
    filters.startDate ||
    filters.endDate ||
    filters.showUnreliableData ||
    filters.recentlyCorrectedOnly;

  const handleCreateTag = async () => {
    const nextTag = newTagText.trim();
    if (!nextTag || !onCreateTag) return;
    await onCreateTag(nextTag);
    setNewTagText("");
  };

  const handleCreateDocumentType = async () => {
    const nextType = newTypeText.trim();
    if (!nextType || !onCreateDocumentType) return;
    try {
      await onCreateDocumentType(nextType);
      setNewTypeText("");
    } catch {
      // The parent reports API errors through the app toast.
    }
  };

  return (
    <div
      className={cn(
        "space-y-6 border-r",
        variant === "sidebar"
          ? "h-screen w-80 overflow-y-auto p-6"
          : "h-full w-full overflow-y-auto border-r-0 p-4 sm:p-6",
        darkMode ? "bg-gray-900 border-gray-700" : "bg-gray-50 border-gray-200",
        className,
      )}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {headerAction}
          <h2 className={`font-semibold ${darkMode ? "text-gray-100" : ""}`}>Filters</h2>
        </div>
        {hasActiveFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Clear all
          </Button>
        )}
      </div>

      {/* Search by Text */}
      <div className="space-y-2">
        <Label htmlFor="search" className={`flex items-center gap-2 ${darkMode ? "text-gray-200" : ""}`}>
          <Search className="w-4 h-4" />
          Search Documents
        </Label>
        <Input
          id="search"
          type="text"
          placeholder="Search keywords, authors, tags, document types..."
          value={filters.searchText}
          onChange={(e) => updateFilter("searchText", e.target.value)}
          className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100 placeholder:text-gray-500" : ""}
        />
        <p className={`text-xs ${darkMode ? "text-gray-400" : "text-gray-500"}`}>
          Try: a name, tag, or document type
        </p>
      </div>

      <div className="min-w-0 space-y-2 rounded-lg border p-3" role="group" aria-label="Data quality filters">
        <Button type="button" variant="ghost" aria-pressed={Boolean(filters.showUnreliableData)} onClick={() => updateFilter("showUnreliableData", !filters.showUnreliableData)} className="h-auto min-w-0 w-full items-start justify-start whitespace-normal px-2 py-2 text-left">
          <span aria-hidden="true" className={`mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 ${filters.showUnreliableData ? "bg-amber-500" : "bg-gray-300"}`}><span className={`h-3 w-3 rounded-full bg-white transition-transform ${filters.showUnreliableData ? "translate-x-3" : ""}`} /></span>
          <span className="min-w-0 flex-1 whitespace-normal break-words leading-5">
            <span className="block">Only show unreviewed files</span>
            <span className="mt-0.5 block text-xs font-normal leading-4 text-muted-foreground">Confidence below 70% or unavailable</span>
          </span>
        </Button>
        <Button type="button" variant="ghost" aria-pressed={Boolean(filters.recentlyCorrectedOnly)} onClick={() => updateFilter("recentlyCorrectedOnly", !filters.recentlyCorrectedOnly)} className="h-auto min-w-0 w-full items-start justify-start whitespace-normal px-2 py-2 text-left">
          <span aria-hidden="true" className={`mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 ${filters.recentlyCorrectedOnly ? "bg-blue-600" : "bg-gray-300"}`}><span className={`h-3 w-3 rounded-full bg-white transition-transform ${filters.recentlyCorrectedOnly ? "translate-x-3" : ""}`} /></span>
          <span className="min-w-0 flex-1 whitespace-normal break-words leading-5">Corrected in the last 30 days</span>
        </Button>
      </div>

      {/* Filter by Tags */}
      <div className={`space-y-3 rounded-xl border p-4 max-h-[50vh] overflow-y-auto ${darkMode ? "border-gray-700 bg-gray-800/70" : "border-gray-200 bg-white"}`}>
        <button type="button" aria-expanded={tagsExpanded} aria-controls={tagContentId} onClick={() => setTagsExpanded((expanded) => !expanded)} className={`flex w-full items-center gap-2 text-left font-medium ${darkMode ? "text-gray-200" : "text-gray-900"}`}>
          {tagsExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <Tag className="w-4 h-4" /> Tags
          {filters.selectedTags.length > 0 && <span className="ml-auto text-xs">{filters.selectedTags.length} selected</span>}
        </button>
        <div id={tagContentId} hidden={!tagsExpanded} className="space-y-3">
        <Input
          type="text"
          placeholder="Search tags..."
          value={tagSearchText}
          onChange={(e) => setTagSearchText(e.target.value)}
          className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100 placeholder:text-gray-500" : ""}
        />
        <div className="flex gap-2">
          <Input
            type="text"
            placeholder="Create new tag..."
            value={newTagText}
            onChange={(e) => setNewTagText(e.target.value)}
            className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100 placeholder:text-gray-500" : ""}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void handleCreateTag();
            }}
            disabled={!newTagText.trim()}
          >
            <Plus className="w-4 h-4 mr-1" />
            Create
          </Button>
        </div>
        {canDeleteTagFromPool && onDeleteTagFromPool && (
          <div className="flex justify-start">
            <Button
              variant={tagDeleteMode ? "default" : "outline"}
              size="sm"
              onClick={() => setTagDeleteMode((prev) => !prev)}
              className={`h-7 text-xs ${tagDeleteMode
                  ? "bg-[#020825] text-gray-100 hover:bg-[#1a2248]"
                  : darkMode
                    ? "text-gray-100"
                    : ""
                }`}
            >
              {tagDeleteMode ? "Done" : "Manage Tags"}
            </Button>
          </div>
        )}
        <div className="flex items-center gap-2">
          <Label className={`text-xs ${darkMode ? "text-gray-400" : "text-gray-500"}`}>Match:</Label>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => updateFilter("tagMatchMode", "any")}
            className={`text-xs h-7 ${(filters.tagMatchMode || "any") === "any" ? "text-blue-500 font-medium" : darkMode ? "text-gray-400" : ""}`}
          >
            <ToggleLeft className="w-4 h-4 mr-1" />
            Any
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => updateFilter("tagMatchMode", "all")}
            className={`text-xs h-7 ${filters.tagMatchMode === "all" ? "text-blue-500 font-medium" : darkMode ? "text-gray-400" : ""}`}
          >
            <ToggleRight className="w-4 h-4 mr-1" />
            All
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {filteredAvailableTags.map((tag) => {
            const isSelected = filters.selectedTags.includes(tag);
            return (
              <div key={tag} className="inline-flex items-center gap-1 min-w-0">
                <Badge
                  variant={isSelected ? "default" : "outline"}
                  className={`cursor-pointer rounded-full px-3 py-1 text-xs max-w-[140px] inline-flex items-center ${isSelected
                      ? "bg-[#020825] text-white hover:bg-[#1a2248]"
                      : darkMode
                        ? "border-gray-600 text-gray-300 hover:bg-gray-700"
                        : "border-gray-300 text-gray-700 hover:bg-gray-100"
                    }`}
                  onClick={() => toggleTag(tag)}
                >
                  <span className="truncate min-w-0">{formatDisplayTerm(tag)}</span>
                  {isSelected && <X className="w-3 h-3 ml-1 shrink-0" />}
                </Badge>
                {tagDeleteMode && canDeleteTagFromPool && onDeleteTagFromPool && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-red-600 hover:text-red-700"
                    title={`Delete '${formatDisplayTerm(tag)}' from tag pool`}
                    onClick={() => {
                      void onDeleteTagFromPool(tag);
                    }}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
        </div>
      </div>

      {/* Filter and manage document types */}
      <div className={`space-y-3 rounded-xl border p-4 max-h-[50vh] overflow-y-auto ${darkMode ? "border-gray-700 bg-gray-800/70" : "border-gray-200 bg-white"}`}>
        <button type="button" aria-expanded={typesExpanded} aria-controls={typeContentId} onClick={() => setTypesExpanded((expanded) => !expanded)} className={`flex w-full items-center gap-2 text-left font-medium ${darkMode ? "text-gray-200" : "text-gray-900"}`}>
          {typesExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <FileText className="h-4 w-4" /> Document Types
          {filters.selectedDocumentTypes.length > 0 && <span className="ml-auto text-xs">{filters.selectedDocumentTypes.length} selected</span>}
        </button>
        <div id={typeContentId} hidden={!typesExpanded} className="space-y-3">
          <Input type="text" aria-label="Search document types" placeholder="Search document types..." value={typeSearchText} onChange={(event) => setTypeSearchText(event.target.value)} className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100 placeholder:text-gray-500" : ""} />
          {canCreateDocumentType && onCreateDocumentType && (
            <div className="flex gap-2">
              <Input aria-label="New document type" value={newTypeText} onChange={(event) => setNewTypeText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void handleCreateDocumentType(); }} placeholder="Add a document type..." className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100 placeholder:text-gray-500" : ""} />
              <Button type="button" variant="outline" size="sm" onClick={() => void handleCreateDocumentType()} disabled={!newTypeText.trim()}><Plus className="mr-1 h-4 w-4" /> Create</Button>
            </div>
          )}
          {canDeleteDocumentType && onDeleteDocumentType && (
            <Button
              variant={typesManageMode ? "default" : "outline"}
              size="sm"
              onClick={() => setTypesManageMode((prev) => !prev)}
              className={`h-7 text-xs ${typesManageMode
                ? "bg-[#020825] text-gray-100 hover:bg-[#1a2248]"
                : darkMode
                  ? "text-gray-100"
                  : ""
              }`}
            >
              {typesManageMode ? "Done" : "Manage Types"}
            </Button>
          )}
          <div className="flex flex-wrap gap-2">
            {filteredAvailableDocumentTypes.map((type) => {
              const selected = filters.selectedDocumentTypes.includes(type);
              return (
                <div key={type} className="inline-flex min-w-0 items-center gap-1">
                  <Badge variant={selected ? "default" : "outline"} role="checkbox" aria-checked={selected} tabIndex={0} className={`cursor-pointer rounded-full px-3 py-1 text-xs ${selected ? "bg-[#020825] text-white hover:bg-[#1a2248]" : darkMode ? "border-gray-600 text-gray-300 hover:bg-gray-700" : "border-gray-300 text-gray-700 hover:bg-gray-100"}`} onClick={() => updateFilter("selectedDocumentTypes", selected ? filters.selectedDocumentTypes.filter((item) => item !== type) : [...filters.selectedDocumentTypes, type])} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); updateFilter("selectedDocumentTypes", selected ? filters.selectedDocumentTypes.filter((item) => item !== type) : [...filters.selectedDocumentTypes, type]); } }}>
                {formatDisplayTerm(type)}{selected && <X className="ml-1 inline h-3 w-3" />}
                  </Badge>
                  {typesManageMode && canDeleteDocumentType && onDeleteDocumentType && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-red-600 hover:text-red-700"
                      title={`Delete '${formatDisplayTerm(type)}' from document types`}
                      aria-label={`Delete document type '${formatDisplayTerm(type)}'`}
                      onClick={() => void onDeleteDocumentType(type)}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              );
            })}
            {filteredAvailableDocumentTypes.length === 0 && <p className="text-xs text-gray-500">{availableDocumentTypes.length === 0 ? "No document types yet." : "No matching document types."}</p>}
          </div>
        </div>
      </div>

      {/* Filter by Author */}
      <div className="space-y-2">
        <Label htmlFor="author" className={`flex items-center gap-2 ${darkMode ? "text-gray-200" : ""}`}>
          <User className="w-4 h-4" />
          Author
        </Label>
        <Input
          type="text"
          placeholder="Search authors..."
          value={authorSearchText}
          onChange={(e) => setAuthorSearchText(e.target.value)}
          className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100 placeholder:text-gray-500" : ""}
        />
        <Select value={filters.author || "all"} onValueChange={(value) => updateFilter("author", value === "all" ? "" : value)}>
          <SelectTrigger id="author" className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100" : ""}>
            <SelectValue placeholder="All authors" />
          </SelectTrigger>
          <SelectContent className={darkMode ? "bg-gray-800 border-gray-700" : ""}>
            <SelectItem value="all">All authors</SelectItem>
            {filteredAvailableAuthors.map((author) => (
              <SelectItem key={author} value={author} className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>
                {author}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Filter by Date */}
      <div className="space-y-2">
        <Label htmlFor="date" className={`flex items-center gap-2 ${darkMode ? "text-gray-200" : ""}`}>
          <Calendar className="w-4 h-4" />
          Date Range
        </Label>
        <Select
          value={filters.dateRange || "all"}
          onValueChange={(value) => {
            const nextDateRange = value === "all" ? "" : value;
            onFiltersChange({
              ...filters,
              dateRange: nextDateRange,
              startDate: value === "custom" ? filters.startDate : undefined,
              endDate: value === "custom" ? filters.endDate : undefined,
            });
          }}
        >
          <SelectTrigger id="date" className={darkMode ? "bg-gray-800 border-gray-700 text-gray-100" : ""}>
            <SelectValue placeholder="All time" />
          </SelectTrigger>
          <SelectContent className={darkMode ? "bg-gray-800 border-gray-700" : ""}>
            <SelectItem value="all" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>All time</SelectItem>
            <SelectItem value="today" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>Today</SelectItem>
            <SelectItem value="week" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>This week</SelectItem>
            <SelectItem value="month" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>This month</SelectItem>
            <SelectItem value="quarter" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>This quarter</SelectItem>
            <SelectItem value="year" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>This year</SelectItem>
            <SelectItem value="custom" className={darkMode ? "text-gray-200 focus:bg-gray-700" : ""}>Custom range...</SelectItem>
          </SelectContent>
        </Select>

        {/* Custom Date Range Pickers */}
        {filters.dateRange === "custom" && (
          <div className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className={`text-xs ${darkMode ? "text-gray-400" : "text-gray-600"}`}>From Date</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={`w-full justify-start text-left font-normal ${darkMode ? "bg-gray-800 border-gray-700 text-gray-100 hover:bg-gray-750" : ""}`}
                  >
                    <Calendar className="mr-2 h-4 w-4" />
                    {filters.startDate ? (
                      format(filters.startDate, "PPP")
                    ) : (
                      <span className={darkMode ? "text-gray-500" : "text-gray-500"}>Pick a date</span>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  className={`w-auto p-0 ${darkMode ? "border-gray-700 bg-gray-800 text-gray-100" : ""}`}
                  align="start"
                >
                  <CalendarComponent
                    mode="single"
                    selected={filters.startDate}
                    onSelect={(date) => updateFilter("startDate", date)}
                    fromYear={1970}
                    toYear={new Date().getFullYear()}
                    captionLayout="dropdown"
                    className={darkMode ? "text-gray-100" : ""}
                    classNames={
                      darkMode
                        ? {
                          day: "size-8 p-0 font-normal text-gray-100 aria-selected:opacity-100",
                          day_outside: "day-outside text-gray-500 aria-selected:text-gray-500",
                          day_disabled: "text-gray-500 opacity-50",
                          head_cell: "rounded-md w-8 font-normal text-[0.8rem] text-gray-400",
                          dropdown: "h-8 rounded-md border border-gray-600 bg-gray-900 px-2 text-sm text-gray-100",
                          nav_button: "size-7 border border-gray-600 bg-transparent p-0 text-gray-200 opacity-70 hover:opacity-100",
                        }
                        : undefined
                    }
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-1">
              <Label className={`text-xs ${darkMode ? "text-gray-400" : "text-gray-600"}`}>To Date</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={`w-full justify-start text-left font-normal ${darkMode ? "bg-gray-800 border-gray-700 text-gray-100 hover:bg-gray-750" : ""}`}
                  >
                    <Calendar className="mr-2 h-4 w-4" />
                    {filters.endDate ? (
                      format(filters.endDate, "PPP")
                    ) : (
                      <span className={darkMode ? "text-gray-500" : "text-gray-500"}>Pick a date</span>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  className={`w-auto p-0 ${darkMode ? "border-gray-700 bg-gray-800 text-gray-100" : ""}`}
                  align="start"
                >
                  <CalendarComponent
                    mode="single"
                    selected={filters.endDate}
                    onSelect={(date) => updateFilter("endDate", date)}
                    fromYear={1970}
                    toYear={new Date().getFullYear()}
                    captionLayout="dropdown"
                    className={darkMode ? "text-gray-100" : ""}
                    classNames={
                      darkMode
                        ? {
                          day: "size-8 p-0 font-normal text-gray-100 aria-selected:opacity-100",
                          day_outside: "day-outside text-gray-500 aria-selected:text-gray-500",
                          day_disabled: "text-gray-500 opacity-50",
                          head_cell: "rounded-md w-8 font-normal text-[0.8rem] text-gray-400",
                          dropdown: "h-8 rounded-md border border-gray-600 bg-gray-900 px-2 text-sm text-gray-100",
                          nav_button: "size-7 border border-gray-600 bg-transparent p-0 text-gray-200 opacity-70 hover:opacity-100",
                        }
                        : undefined
                    }
                    disabled={(date) =>
                      filters.startDate ? date < filters.startDate : false
                    }
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
            </div>

            {filters.startDate && filters.endDate && (
              <p className={`text-xs ${darkMode ? "text-gray-400" : "text-gray-600"}`}>
                {format(filters.startDate, "MMM d, yyyy")} →{" "}
                {format(filters.endDate, "MMM d, yyyy")}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Active Filters Summary */}
      {hasActiveFilters && (
        <div className={`pt-4 border-t space-y-2 ${darkMode ? "border-gray-700" : ""}`}>
          <p className={`text-sm font-medium ${darkMode ? "text-gray-200" : ""}`}>Active Filters:</p>
          <div className={`space-y-1 text-sm ${darkMode ? "text-gray-400" : "text-gray-600"}`}>
            {filters.searchText && (
              <p>• Text: "{filters.searchText}"</p>
            )}
            {filters.selectedTags.length > 0 && (
              <p>• Tags ({filters.tagMatchMode === "all" ? "ALL" : "ANY"}): {filters.selectedTags.map(formatDisplayTerm).join(", ")}</p>
            )}
            {filters.selectedDocumentTypes.length > 0 && <p>• Document types: {filters.selectedDocumentTypes.map(formatDisplayTerm).join(", ")}</p>}
            {filters.author && <p>• Author: {filters.author}</p>}
            {filters.dateRange && <p>• Date: {filters.dateRange}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
