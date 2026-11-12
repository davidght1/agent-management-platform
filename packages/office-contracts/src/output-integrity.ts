/** A saved response is bounded independently from the model's context window. */
export const MAX_SAVED_OUTPUT_BYTES = 80_000;
export const OUTPUT_INCOMPLETE_PREFIX = 'Output incomplete:';
export const OUTPUT_SIZE_WARNING = `${OUTPUT_INCOMPLETE_PREFIX} the response exceeded the saved-output limit. Request a smaller complete deliverable or split it into files.`;
export const OUTPUT_TOKEN_LIMIT_WARNING = `${OUTPUT_INCOMPLETE_PREFIX} the model reached its output token limit. Review the partial response and request a smaller complete deliverable.`;
export const OUTPUT_EMPTY_WARNING = `${OUTPUT_INCOMPLETE_PREFIX} the runtime completed without a visible text response. No usable product was verified.`;
export const OUTPUT_SIZE_MARKER = '\n[Output incomplete: saved response exceeded the output limit.]';

export function isIncompleteOutputWarning(error: string | null | undefined): boolean {
  return typeof error === 'string' && error.startsWith(OUTPUT_INCOMPLETE_PREFIX);
}

/** Never cut a UTF-8 code point or discard a document's opening structure. */
export function utf8Prefix(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let low = 0, high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encoder.encode(value.slice(0, middle)).length <= maxBytes) low = middle;
    else high = middle - 1;
  }
  // A binary-search midpoint can end between an astral character's surrogates.
  if (low && /[\uD800-\uDBFF]/.test(value[low - 1]!) && /[\uDC00-\uDFFF]/.test(value[low] ?? '')) low--;
  return value.slice(0, low);
}

export function boundSavedOutput(value: string): { output: string; truncated: boolean } {
  if (new TextEncoder().encode(value).length <= MAX_SAVED_OUTPUT_BYTES) return { output: value, truncated: false };
  return { output: utf8Prefix(value, MAX_SAVED_OUTPUT_BYTES - new TextEncoder().encode(OUTPUT_SIZE_MARKER).length) + OUTPUT_SIZE_MARKER, truncated: true };
}
