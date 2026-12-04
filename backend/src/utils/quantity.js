/**
 * Quantity validation for every stock-moving endpoint.
 *
 * Units are whole things: a quantity must be an integer, and (depending on
 * the operation) positive or non-negative. Numeric strings are coerced —
 * `"2"` is 2 — because form-encoded and hand-rolled API clients send them,
 * but coercion happens *before* any arithmetic so `"2" + "3"` can never
 * concatenate into 23 units. Booleans, null, empty strings, fractions,
 * negatives (where not allowed) and non-numeric values all return null so
 * the caller can answer 400.
 */
function coerceInteger(value) {
  if (typeof value === 'boolean' || value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

/** A whole number of units above zero (order lines, transfer lines). */
export function parsePositiveInteger(value) {
  const number = coerceInteger(value);
  return number !== null && number > 0 ? number : null;
}

/** A whole number of units, zero allowed (absolute stock levels/targets). */
export function parseNonNegativeInteger(value) {
  const number = coerceInteger(value);
  return number !== null && number >= 0 ? number : null;
}

/** A signed whole-number delta, zero excluded by the caller if inappropriate. */
export function parseInteger(value) {
  return coerceInteger(value);
}
