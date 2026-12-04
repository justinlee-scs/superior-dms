/** Treat the legacy company label prefix as an alias of the canonical vendor prefix. */
export function tagsForDisplay(tags: string[]): string[] {
  return [...new Set(tags.map((tag) =>
    tag.startsWith("company:") ? `vendor:${tag.slice("company:".length)}` : tag,
  ))];
}

/** Human-readable label for underscore-delimited catalog names and tags. */
export function formatDisplayTerm(value: string): string {
  const acronyms = new Set(["gst", "pst", "po", "id", "usa", "cra"]);
  const [rawType, ...rawParts] = value.split(":");
  const formatWords = (part: string) => part
      .replace(/[_-]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => {
        const lower = word.toLowerCase();
        return acronyms.has(lower)
          ? lower.toUpperCase()
          : `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
      })
      .join(" ");
  if (rawParts.length === 0) return formatWords(rawType);
  const type = rawType.trim().toLowerCase();
  const detail = formatWords(rawParts.join(": "));
  if (["vendor", "company", "supplier"].includes(type)) return `Issued by ${detail}`;
  if (type === "project") return `Project ${detail}`;
  if (type === "security_clearance") return `Restricted to ${detail}`;
  if (type === "document_type") return formatWords(rawParts.join(" "));
  if (["due_date", "payment_due_date"].includes(type)) return `Due ${detail}`;
  return `${formatWords(rawType)} · ${detail}`;
}
