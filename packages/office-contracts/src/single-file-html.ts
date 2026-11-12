const startsHtml = /^(?:<!doctype\s+html\b|<html\b)/i;

/**
 * Select a single HTML preview without rewriting its recorded source. This is a
 * format boundary, not HTML sanitization or evidence that the app works: callers
 * must retain the opaque preview sandbox and the exact original artifact.
 */
export function extractSingleFileHtml(content: string): string | null {
  const trimmed = content.trim();
  // Preserve the existing raw-file and whole-fence formats, including files
  // whose correctness must still be assessed in the preview.
  if (startsHtml.test(trimmed)) return trimmed;
  const fences = [...trimmed.matchAll(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*\r?$/gm)];
  const wholeFence = trimmed.match(/^```html\s*\n([\s\S]*?)\n```$/i)?.[1]?.trim();
  if (wholeFence && startsHtml.test(wholeFence)) {
    // The old whole-fence regex could swallow several files/documents as one.
    // Preserve its file format, but do not select an ambiguous bundle as an app.
    if (fences.length !== 2 || multipleDocuments(wholeFence)) return null;
    return wholeFence;
  }

  // A model may explain a single app before/after its HTML fence. Only unwrap
  // this new format when there is no choice between files or document roots.
  if (fences.length !== 2) return null;
  const [opening, closing] = fences;
  if (!opening || !closing || !/^[ \t]*```html[ \t]*\r?$/i.test(opening[0]) || !/^[ \t]*```[ \t]*\r?$/.test(closing[0])) return null;
  const outside = trimmed.slice(0, opening.index) + trimmed.slice(closing.index! + closing[0].length);
  if (/[`~]{3,}|<(?:!|\/?[a-z])/i.test(outside)) return null;
  const html = trimmed.slice(opening.index! + opening[0].length, closing.index).trim();
  if (!/^(?:<!doctype\s+html\b[^>]*>\s*)?<html\b[^>]*>/i.test(html) || !/<\/html\s*>$/i.test(html)) return null;
  const markup = documentMarkup(html);
  // Closing HTML text inside an unfinished script/style/comment is not a
  // completed document. Closed raw-text content may itself contain HTML strings.
  if (/<!--|<(?:script|style|textarea|title)\b/i.test(markup)) return null;
  if ((markup.match(/<html\b/gi)?.length ?? 0) !== 1 || (markup.match(/<\/html\s*>/gi)?.length ?? 0) !== 1 || (markup.match(/<!doctype\s+html\b/gi)?.length ?? 0) > 1) return null;
  return html;
}

function multipleDocuments(html: string): boolean {
  const markup = documentMarkup(html);
  return (markup.match(/<html\b/gi)?.length ?? 0) > 1 || (markup.match(/<\/html\s*>/gi)?.length ?? 0) > 1 || (markup.match(/<!doctype\s+html\b/gi)?.length ?? 0) > 1;
}

function documentMarkup(html: string): string {
  return html.replace(/<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}
