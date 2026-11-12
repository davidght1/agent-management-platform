// Display-only QA normalization. Never use this to validate user input.
// Accept comma grouping only when EVERY group is structurally valid.
export function parseQaNumericMetric(text) {
  if (typeof text !== 'string') return null;
  const value = text.trim();
  const plain = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const grouped = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
  if (!plain.test(value) && !grouped.test(value)) return null;
  const parsed = Number(value.replaceAll(',', ''));
  return Number.isFinite(parsed) ? parsed : null;
}
export function qaNumericMetricEquals(text, expected) {
  const parsed = parseQaNumericMetric(text);
  return parsed !== null && parsed === expected;
}
export function qaTwoDecimalMetricEquals(text, expected) {
  const value = text.trim();
  return /^[+-]?(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)\.\d{2}$/.test(value)
    && qaNumericMetricEquals(value, Number(expected));
}
