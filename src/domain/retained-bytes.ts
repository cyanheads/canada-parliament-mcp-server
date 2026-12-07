/**
 * @fileoverview Heap-size estimate for JSON-shaped values held in byte-bounded caches.
 * @module domain/retained-bytes
 */

/** Bytes per character of a flat string: two once any character is outside Latin-1. */
function charBytes(value: string): number {
  for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) > 0xff) return 2;
  return 1;
}

/**
 * Estimated heap bytes a JSON-shaped value retains once its strings are flat copies: a string's
 * header plus its characters; an object's or array's header plus one slot per entry. Cached bill
 * texts measure 1.08 to 1.27 times this estimate on Bun 1.4 and Node 26; the OpenParliament
 * current-MP list measures about 0.84 to 1.2 times it.
 */
export function retainedBytes(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * charBytes(value);
  if (value === null || typeof value !== 'object') return 8;
  const entries = Array.isArray(value) ? value : Object.values(value);
  let total = 32;
  for (const entry of entries) total += 8 + retainedBytes(entry);
  return total;
}
